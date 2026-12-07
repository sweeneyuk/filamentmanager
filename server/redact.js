// Blanks login tokens and sign-in codes before a web address is written to the log.
const SECRET_PARAMS = new Set(['token', 'code']);

const decode = (name) => {
  try {
    return decodeURIComponent(name);
  } catch {
    return name;
  }
};

const redactUrl = (url) => url.replace(/([?&])([^=&#]*)=[^&#]*/g, (match, separator, name) => (
  SECRET_PARAMS.has(decode(name).toLowerCase()) ? `${separator}${name}=[hidden]` : match
));

module.exports = { redactUrl };
