async function main() {
  const db = require('../firebase');
  const snapshot = await db.collection('users').get();
  const users = snapshot.docs.map(doc => {
    const data = doc.data() || {};
    return {
      id: doc.id,
      username: data.username || null,
      nombre: data.nombre || null,
      role: data.role || null,
      active: data.active !== false,
      updatedAt: data.updatedAt || null,
      lastLoginAt: data.lastLoginAt || null
    };
  });
  console.log(JSON.stringify({ count: users.length, users }, null, 2));
  await db.terminate();
}

main().catch(error => {
  console.error(JSON.stringify({ error: error.message, stack: error.stack }, null, 2));
  process.exit(1);
});
