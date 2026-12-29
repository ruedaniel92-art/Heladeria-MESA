export function calculateSaleAddonsTotal(addons) {
  return (Array.isArray(addons) ? addons : []).reduce((sum, addon) => sum + Number(addon.cantidad || 0) * Number(addon.precio || 0), 0);
}

export function calculateSaleComponentsTotal(components, itemQuantity = 1) {
  const quantity = Number(itemQuantity || 0);
  return (Array.isArray(components) ? components : []).reduce((sum, component) => (
    sum + Number(component.cantidad || 0) * Number(component.precio || 0) * quantity
  ), 0);
}