/** Validate registered non-secret scalar form parameters. */
export function parameterValueAllowed(field, value) {
  if (!field) return false;
  if (field.type !== 'text') return Array.isArray(field.options) && field.options.includes(value);
  if (value == null || value === '') return field.required !== true;
  if (typeof value !== 'string' || value.length > (field.maxLength || 128) || /[\x00-\x1f\x7f]/.test(value)) return false;
  try { return !field.pattern || new RegExp(field.pattern).test(value); }
  catch { return false; }
}
