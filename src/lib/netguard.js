// Stops users from pointing "SMTP host" at the server's own network (SSRF):
// loopback, private ranges, link-local / cloud metadata, multicast, etc. are refused.
const dns = require('dns').promises;
const net = require('net');

function isPrivateIPv4(ip) {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b] = p;
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0)
    || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}
function isPrivateIPv6(ip) {
  const v = ip.toLowerCase();
  if (v === '::' || v === '::1') return true;
  if (v.startsWith('::ffff:')) return isPrivateIPv4(v.slice(7));
  return /^(fc|fd|fe8|fe9|fea|feb|ff)/.test(v);
}
const isPrivateIP = (ip) => (net.isIPv4(ip) ? isPrivateIPv4(ip) : net.isIPv6(ip) ? isPrivateIPv6(ip) : true);

// Errors about the host carry field 'host' so the form can mark that box.
const hostError = (message) => Object.assign(new Error(message), { field: 'host' });

// Returns a public IP to connect to, or throws a message that is safe to show.
async function resolvePublicHost(host) {
  const h = String(host || '').trim().toLowerCase();
  if (!h || h.length > 253 || !/^[a-z0-9.-]+$/.test(h) || h.startsWith('.') || h.endsWith('.') || h === 'localhost') {
    throw hostError('Enter a valid SMTP host name, e.g. smtp.gmail.com');
  }
  if (net.isIP(h)) {
    if (isPrivateIP(h)) throw hostError('This SMTP host is not allowed.');
    return h;
  }
  let addrs;
  try {
    addrs = await dns.lookup(h, { all: true });
  } catch {
    throw hostError(`Could not find the SMTP server "${h}". Check the host name.`);
  }
  if (!addrs.length || addrs.some((a) => isPrivateIP(a.address))) throw hostError('This SMTP host is not allowed.');
  return addrs[0].address;
}

module.exports = { resolvePublicHost, isPrivateIP };
