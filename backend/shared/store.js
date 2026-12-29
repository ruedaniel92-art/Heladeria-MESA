function createFirestoreStore({
  db,
  collections,
  assignCollectionData,
  collectionCacheMs = {},
  defaultCollectionCacheMs = 2 * 60 * 1000
}) {
  const collectionCacheState = Object.values(collections).reduce((accumulator, collectionName) => {
    accumulator[collectionName] = { loadedAt: 0, hasLoaded: false };
    return accumulator;
  }, {});

  function getCollectionCacheDuration(collectionName) {
    return Number(collectionCacheMs[collectionName] || defaultCollectionCacheMs);
  }

  function markCollectionCache(collectionName, timestamp = Date.now()) {
    if (!collectionCacheState[collectionName]) {
      collectionCacheState[collectionName] = { loadedAt: 0, hasLoaded: false };
    }
    collectionCacheState[collectionName].loadedAt = timestamp;
    collectionCacheState[collectionName].hasLoaded = true;
  }

  function shouldHydrateCollection(collectionName, forceRefresh = false) {
    if (forceRefresh) {
      return true;
    }

    const cacheEntry = collectionCacheState[collectionName];
    if (!cacheEntry?.hasLoaded) {
      return true;
    }

    return Date.now() - Number(cacheEntry.loadedAt || 0) >= getCollectionCacheDuration(collectionName);
  }

  function sanitizeFirestoreValue(value) {
    if (Array.isArray(value)) {
      return value.map(sanitizeFirestoreValue);
    }

    if (value && typeof value === "object") {
      return Object.entries(value).reduce((accumulator, [key, nestedValue]) => {
        if (nestedValue !== undefined) {
          accumulator[key] = sanitizeFirestoreValue(nestedValue);
        }
        return accumulator;
      }, {});
    }

    return value;
  }

  const snapshots = new Map();
  // Object spreads retain the read version, while JSON and Firestore payloads omit it.
  const readVersion = Symbol("firestoreVersion");

  async function loadCollection(collectionName) {
    const snapshot = await db.collection(collectionName).get();
    const versions = new Map();
    const records = snapshot.docs.map(doc => {
      const row = { ...doc.data(), id: doc.id };
      row[readVersion] = { collectionName, id: doc.id, time: doc.updateTime, json: JSON.stringify(row) };
      versions.set(doc.id, row[readVersion]);
      return row;
    });
    return { records, versions };
  }

  async function hydrateStore(collectionNames = null, options = {}) {
    const { forceRefresh = false } = options;
    const targetCollections = Array.isArray(collectionNames) && collectionNames.length
      ? collectionNames
      : Object.values(collections);

    const uniqueCollections = [...new Set(targetCollections)].filter(collectionName => shouldHydrateCollection(collectionName, forceRefresh));
    if (!uniqueCollections.length) {
      return;
    }

    const loadedCollections = await Promise.all(uniqueCollections.map(async collectionName => ({
      collectionName,
      ...await loadCollection(collectionName)
    })));

    loadedCollections.forEach(({ collectionName, records, versions }) => {
      snapshots.set(collectionName, versions);
      assignCollectionData(collectionName, records);
      markCollectionCache(collectionName);
    });
  }

  function createDocId(collectionName) {
    return db.collection(collectionName).doc().id;
  }

  async function saveRecord(collectionName, record, { createOnly = false, remainingAdmin = null } = {}) {
    const id = String(record.id || createDocId(collectionName));
    const payload = sanitizeFirestoreValue({ ...record, id });
    const writes = [{ type: createOnly ? "create" : "set", collection: collectionName, id, data: record }];
    if (remainingAdmin) {
      // Pin a second active admin in the same atomic batch. A concurrent demotion
      // of that user makes the version guard fail, without replacing other fields.
      writes.push({ type: "set", collection: collectionName, id: remainingAdmin.id,
        data: { [readVersion]: remainingAdmin[readVersion], role: "admin" } });
    }
    await commitBatch(writes);
    return payload;
  }

  async function deleteRecord(collectionName, id) {
    await commitBatch([{ type: "delete", collection: collectionName, id }]);
  }

  function invalidateStore() {
    Object.values(collectionCacheState).forEach(entry => { entry.hasLoaded = false; });
  }

  async function commitBatch(operations) {
    const batch = db.batch();
    const pending = new Map();
    const touched = new Set();
    for (const op of operations) {
      if (op) pending.set(op.collection + "/" + op.id, op);
    }
    for (const op of pending.values()) {
      const id = String(op.id);
      const source = op.data?.[readVersion];
      const previous = source?.collectionName === op.collection && source.id === id
        ? source : snapshots.get(op.collection)?.get(id);
      const ref = db.collection(op.collection).doc(id);
      // A stale instance must never overwrite another till's sale or stock.
      if (op.type === "delete") {
        if (!previous) continue;
        batch.delete(ref, { lastUpdateTime: previous.time });
      } else {
        const payload = sanitizeFirestoreValue({ ...op.data, id });
        if (!previous || op.type === "create") {
          batch.create(ref, payload);
        } else {
          if (previous.json === JSON.stringify(payload)) continue;
          batch.update(ref, payload, { lastUpdateTime: previous.time });
        }
      }
      touched.add(op.collection);
    }
    if (!touched.size) return;
    try {
      await batch.commit();
    } catch (error) {
      invalidateStore();
      if ([5, 6, 9].includes(Number(error.code))) {
        error.status = 409;
        error.publicMessage = "Los datos cambiaron en otra sesion. Actualiza y revisa antes de guardar de nuevo.";
      }
      throw error;
    }
    touched.forEach(name => { collectionCacheState[name].hasLoaded = false; });
  }

  return {
    invalidateStore,
    commitBatch,
    createDocId,
    deleteRecord,
    hydrateStore,
    sanitizeFirestoreValue,
    saveRecord
  };
}

module.exports = {
  createFirestoreStore
};
