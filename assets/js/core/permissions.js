export function buildDefaultModulePermissions(role = "user") {
  const isAdmin = String(role || "user") === "admin";
  return {
    dashboard: true,
    ingreso: isAdmin,
    compras: isAdmin,
    ventas: isAdmin,
    pagos: isAdmin,
    efectivo: isAdmin,
    sabores: isAdmin,
    inventario: isAdmin,
    seguridad: isAdmin
  };
}

function toPermissionBoolean(value, fallback = false) {
  if (value === undefined || value === null) {
    return Boolean(fallback);
  }
  if (typeof value === "boolean") {
    return value;
  }
  if (typeof value === "number") {
    return value !== 0;
  }
  if (typeof value === "string") {
    const normalized = value.trim().toLowerCase();
    if (["true", "1", "yes", "si", "on"].includes(normalized)) {
      return true;
    }
    if (["false", "0", "no", "off", ""].includes(normalized)) {
      return false;
    }
  }
  return Boolean(value);
}

export const MODULE_TAB_PERMISSION_KEYS = {
  dashboard: ["overview", "cashflow", "income-statement"],
  compras: ["new", "registro", "payables"],
  ventas: ["new", "registro", "receivables"],
  pagos: ["new", "registro", "pending", "catalog"],
  efectivo: ["cash", "bank", "transfers", "settings", "external"],
  sabores: ["flavors", "toppings", "sauces"],
  inventario: ["summary", "kardex", "initial", "adjustments", "production"]
};

export const MODULE_TAB_PERMISSION_LABELS = {
  dashboard: {
    overview: "Resumen",
    cashflow: "Flujo de efectivo",
    "income-statement": "Estado de resultados"
  },
  compras: {
    new: "Nueva compra",
    registro: "Registro",
    payables: "Cuentas por pagar"
  },
  ventas: {
    new: "Nueva venta",
    registro: "Registro",
    receivables: "Cuentas por cobrar"
  },
  pagos: {
    new: "Nuevo pago",
    registro: "Registro",
    pending: "Pendientes tarjeta",
    catalog: "Clasificaciones"
  },
  efectivo: {
    cash: "Caja",
    bank: "Bancos",
    transfers: "Traslados",
    settings: "Configuracion",
    external: "Deudas externas"
  },
  sabores: {
    flavors: "Sabores",
    toppings: "Toppings",
    sauces: "Salsas"
  },
  inventario: {
    summary: "Resumen",
    kardex: "Kardex",
    initial: "Inventario inicial",
    adjustments: "Ajustes",
    production: "Produccion"
  }
};

export function buildDefaultTabPermissions(role = "user", modulePermissions) {
  const normalizedModulePermissions = normalizeModulePermissions(modulePermissions, role);
  const isAdmin = String(role || "user") === "admin";

  return Object.entries(MODULE_TAB_PERMISSION_KEYS).reduce((accumulator, [moduleName, subroutes]) => {
    const moduleEnabled = isAdmin || Boolean(normalizedModulePermissions[moduleName]);
    accumulator[moduleName] = subroutes.reduce((subrouteAccumulator, subroute) => {
      subrouteAccumulator[subroute] = moduleEnabled;
      return subrouteAccumulator;
    }, {});
    return accumulator;
  }, {});
}

export function normalizeTabPermissions(tabPermissions, role = "user", modulePermissions) {
  const normalizedModulePermissions = normalizeModulePermissions(modulePermissions, role);
  const defaults = buildDefaultTabPermissions(role, normalizedModulePermissions);
  const isAdmin = String(role || "user") === "admin";

  if (!tabPermissions || typeof tabPermissions !== "object") {
    return defaults;
  }

  return Object.entries(MODULE_TAB_PERMISSION_KEYS).reduce((accumulator, [moduleName, subroutes]) => {
    const source = tabPermissions[moduleName] && typeof tabPermissions[moduleName] === "object"
      ? tabPermissions[moduleName]
      : null;
    const moduleHasExplicitTabs = Boolean(source);
    const moduleEnabled = isAdmin || Boolean(normalizedModulePermissions[moduleName]);

    accumulator[moduleName] = subroutes.reduce((subrouteAccumulator, subroute) => {
      if (!moduleEnabled) {
        subrouteAccumulator[subroute] = false;
      } else if (isAdmin) {
        subrouteAccumulator[subroute] = true;
      } else {
        const fallbackValue = moduleHasExplicitTabs ? false : defaults[moduleName][subroute];
        subrouteAccumulator[subroute] = toPermissionBoolean(source?.[subroute], fallbackValue);
      }
      return subrouteAccumulator;
    }, {});


    return accumulator;
  }, {});
}

export function normalizeModulePermissions(permissions, role = "user") {
  const defaults = buildDefaultModulePermissions(role);
  if (!permissions || typeof permissions !== "object") {
    return defaults;
  }

  return Object.keys(defaults).reduce((accumulator, key) => {
    accumulator[key] = String(role || "user") === "admin"
      ? true
      : toPermissionBoolean(permissions[key], defaults[key]);
    return accumulator;
  }, {});
}
