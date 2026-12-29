// Keyboard readers send short bursts ending in Enter. Preserve leading zeroes.
export function createReader(getTarget, receive) {
  let code, size, target, last, invalid;
  function reset() {
    code = '';
    size = 0;
    target = null;
    last = -Infinity;
    invalid = false;
  }
  reset();

  function keydown(event, editing = false) {
    const { key, timeStamp } = event;
    if (event.defaultPrevented || event.ctrlKey || event.altKey || event.metaKey ||
        event.isComposing || event.repeat) return reset();
    if (key === 'Shift') return;
    if (timeStamp - last > 65 || timeStamp < last) reset();
    if (key === 'Enter') {
      const value = code.trim(), start = target, length = size, rejected = invalid;
      reset();
      if (length < 4) return;
      // Eat the suffix even when paused so it cannot submit or click a button.
      event.preventDefault();
      if (!editing && start && !rejected && value.length >= 4 && start === getTarget()) {
        receive(start, value.toUpperCase());
      }
      return;
    }
    if (key.length !== 1) return reset();
    if (!size) {
      if (key === ' ') return;
      target = editing ? null : getTarget();
    }
    last = timeStamp;
    size++;
    // In a form only measure timing. Never store or interpret the typed text.
    if (editing || !target) {
      target = null;
      return;
    }
    if (key === ' ') event.preventDefault();
    if (size > 64 || !/^[a-zA-Z0-9./+%$ -]$/.test(key)) invalid = true;
    if (!invalid) code += key;
  }
  return { reset, keydown };
}
