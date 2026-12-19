// POC: Sabre SOAP relay-equivalent.
// Input:  { body: "<soap xml>", soapAction?: "...", contentType?: "..." }
//         The body is forwarded as-is. Request decryption is NOT done here.
// Output: { status, body }
// Env:    UPSTREAM_URL (required), PAN_SCAN_ENABLED=true to encrypt card numbers in remark text,
//         REJECT_CIPHERTEXT=true to refuse requests that still contain ev:...:$ strings.

const CT = /ev:[A-Za-z0-9]+:.*?:\$/;
const CANDIDATE = /(?<![0-9])(?:[0-9][ -]?){12,18}[0-9](?![0-9])/g;

const luhn = (d) => {
  let sum = 0, dbl = false;
  for (let i = d.length - 1; i >= 0; i--) {
    let n = +d[i];
    if (dbl && (n *= 2) > 9) n -= 9;
    sum += n;
    dbl = !dbl;
  }
  return sum % 10 === 0;
};

const NETWORKS = [
  [/^4/, [13, 16, 19]],
  [/^(5[1-5]|222[1-9]|22[3-9]\d|2[3-6]\d\d|27[01]\d|2720)/, [16]],
  [/^3[47]/, [15]],
  [/^(6011|64[4-9]|65)/, [16, 17, 18, 19]],
  [/^(30[0-5]|3[689])/, [14, 15, 16, 17, 18, 19]],
  [/^35(2[89]|[3-8]\d)/, [16, 17, 18, 19]],
  [/^62/, [16, 17, 18, 19]],
];
const isCard = (d) =>
  luhn(d) && NETWORKS.some(([re, lens]) => re.test(d) && lens.includes(d.length));

// Encrypt only the card numbers inside a piece of text.
async function encryptPans(text, encrypt) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(CANDIDATE)) {
    const digits = m[0].replace(/[ -]/g, "");
    if (!isCard(digits)) continue;
    out.push(text.slice(last, m.index), await encrypt(digits));
    last = m.index + m[0].length;
  }
  out.push(text.slice(last));
  return out.join("");
}

exports.handler = async (data, context) => {
  const url = process.env.UPSTREAM_URL;
  if (!url || !data || typeof data.body !== "string") {
    return { status: 400, error: "INVALID_PAYLOAD" };
  }
  const body = data.body;
  if (process.env.REJECT_CIPHERTEXT === "true" && CT.test(body)) return { status: 422, error: "UNDECRYPTED_CIPHERTEXT" };

  let res, text;
  try {
    res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": data.contentType || "text/xml; charset=utf-8",
        ...(data.soapAction ? { SOAPAction: data.soapAction } : {}),
      },
      body,
      signal: AbortSignal.timeout(50000),
    });
    text = await res.text();
  } catch (e) {
    return { status: 502, error: "UPSTREAM_ERROR" };
  }

  try {
    // 1. Whole-value: <...CardNumber>value</...CardNumber>
    text = await replaceAsync(
      text,
      /(<(?:\w+:)?CardNumber\b[^>]*>)([^<]+)(<\/)/g,
      async (_, open, val, close) =>
        /ev:|[X*]/.test(val) || !val.trim() ? open + val + close : open + (await context.encrypt(val.trim())) + close
    );
    // 2. Card numbers inside <Text> (remark) elements.
    if (process.env.PAN_SCAN_ENABLED === "true") {
      text = await replaceAsync(
        text,
        /(<(?:\w+:)?Text\b[^>]*>)([^<]*)(<\/)/g,
        async (_, open, val, close) =>
          open + (await encryptPans(val, (d) => context.encrypt(d))) + close
      );
    }
  } catch (e) {
    return { status: 500, error: "ENCRYPTION_FAILED" }; // fail closed
  }
  return { status: res.status, body: text };
};

async function replaceAsync(str, re, fn) {
  const parts = [];
  let last = 0;
  for (const m of str.matchAll(re)) {
    parts.push(str.slice(last, m.index), await fn(...m));
    last = m.index + m[0].length;
  }
  parts.push(str.slice(last));
  return parts.join("");
}
