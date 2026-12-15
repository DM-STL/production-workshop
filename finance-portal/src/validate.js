export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const bad = (msg) => new HttpError(400, msg);
export const notFound = () => new HttpError(404, 'Not found.');
export const forbidden = () => new HttpError(403, 'You do not have access to this action.');

export function str(v, name, { max = 500, required = true, min = 0 } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`${name} is required.`);
    return null;
  }
  if (typeof v !== 'string') throw bad(`${name} must be text.`);
  const s = v.trim();
  if (required && !s) throw bad(`${name} is required.`);
  if (s.length < min) throw bad(`${name} is too short.`);
  if (s.length > max) throw bad(`${name} is too long (max ${max} characters).`);
  return s;
}

export function num(v, name, { required = true, min = -1e12, max = 1e12 } = {}) {
  if (v == null || v === '') {
    if (required) throw bad(`${name} is required.`);
    return null;
  }
  const n = typeof v === 'number' ? v : Number(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`${name} must be a number between ${min} and ${max}.`);
  return n;
}

export function oneOf(v, name, options) {
  if (!options.includes(v)) throw bad(`${name} must be one of: ${options.join(', ')}.`);
  return v;
}

export function id(v, name = 'id') {
  const n = Number(v);
  if (!Number.isInteger(n) || n <= 0) throw bad(`Invalid ${name}.`);
  return n;
}

export function date(v, name, { required = false } = {}) {
  const s = str(v, name, { max: 10, required });
  if (s == null) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s))) throw bad(`${name} must be a date (YYYY-MM-DD).`);
  return s;
}

export function period(v, name = 'Period') {
  const s = str(v, name, { max: 7 });
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(s)) throw bad(`${name} must look like YYYY-MM.`);
  return s;
}

export function color(v) {
  const s = str(v, 'Accent color', { max: 7 });
  if (!/^#[0-9a-fA-F]{6}$/.test(s)) throw bad('Accent color must be a hex color like #1f5fbf.');
  return s;
}
