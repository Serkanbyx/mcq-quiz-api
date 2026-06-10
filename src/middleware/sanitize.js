// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001F\u007F]/g;

/**
 * Recursive input sanitizer.
 * Trims whitespace and strips invisible control characters from string values.
 * Angle brackets and other printable characters are preserved so legitimate
 * content (e.g. "Is 5 > 3?") is not corrupted; output encoding for XSS is the
 * responsibility of the consuming client, as this API only returns JSON.
 */
const sanitizeValue = (value) => {
  if (typeof value === "string") {
    return value.replace(CONTROL_CHARS, "").trim();
  }

  if (Array.isArray(value)) {
    return value.map(sanitizeValue);
  }

  if (value !== null && typeof value === "object") {
    const sanitized = {};
    for (const key of Object.keys(value)) {
      sanitized[key] = sanitizeValue(value[key]);
    }
    return sanitized;
  }

  return value;
};

const sanitizeBody = (req, _res, next) => {
  if (req.body && typeof req.body === "object") {
    req.body = sanitizeValue(req.body);
  }
  next();
};

module.exports = { sanitizeBody, sanitizeValue };
