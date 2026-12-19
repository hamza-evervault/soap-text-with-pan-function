# Sabre SOAP Function (PoC)

An [Evervault Function](https://docs.evervault.com/functions) that forwards a SOAP request to an
upstream (PutsReq for the demo, Sabre in real use) and encrypts card data in the SOAP **response**:

1. `<CardNumber>` values are encrypted as a whole.
2. Inside `<Text>` elements (for example FOP remarks) it finds card numbers and encrypts **only the
   card number**. A number counts as a card if it is 13-19 digits, passes the Luhn check and has a
   valid card-network prefix. The rest of the text stays unchanged.

| Sabre response | Returned to caller |
| --- | --- |
| `<Text>CC VI4111111111111111 EXP 1227</Text>` | `<Text>CC VIev:…:$ EXP 1227</Text>` |
| `<Text>BA4XXXXXXXXXXX0006¥01/23</Text>` | unchanged (masked) |

## What is a Function?

Functions are serverless code that runs inside Evervault. You call one through the Run API with a
JSON payload, and the handler's return value comes back in the response. Unlike a
[Relay](https://docs.evervault.com/relay), a Function is **not a transparent proxy**: the SOAP XML
travels as a string inside JSON, and the caller unwraps `result.body`.

Links:
- Functions docs: https://docs.evervault.com/functions
- Run API reference ("Run a Function"): https://docs.evervault.com/api
- Relay docs: https://docs.evervault.com/relay
- Insomnia: https://insomnia.rest
- PutsReq (mock HTTP endpoint): https://putsreq.com

## Files

- `index.js`: the handler (`exports.handler`), no dependencies
- `function.toml`: Function config (name, runtime, timeout)
- `package.json`

## Configuration

Set in the Evervault Dashboard (Function → Environment):

| Variable | Purpose |
| --- | --- |
| `UPSTREAM_URL` | Required. Where the SOAP request is forwarded (your PutsReq bucket URL) |
| `PAN_SCAN_ENABLED` | `true` to encrypt card numbers found inside `<Text>` elements |
| `REJECT_CIPHERTEXT` | Optional. `true` to refuse requests that still contain `ev:…:$` strings |

Also add `putsreq.com` to the Function's outbound allowlist (Dashboard → Function → Networking).

## Deploy

```bash
ev function deploy
```

## Test (PutsReq + Insomnia)

### 1. Set up the PutsReq mock

1. Create a bucket at https://putsreq.com and copy its URL.
2. Open the bucket's **Response Builder** and paste:

   ```js
   var xml = [
     '<?xml version="1.0" encoding="UTF-8"?>',
     '<SOAP-ENV:Envelope xmlns:SOAP-ENV="http://schemas.xmlsoap.org/soap/envelope/">',
     '<SOAP-ENV:Body>',
     '<TravelItineraryReadRS>',
     '<TravelItinerary>',
     '<ItineraryRef ID="ABCDEF"/>',
     '<PaymentCard>',
     '<CardNumber>4111111111111111</CardNumber>',
     '<ExpireDate>2027-12</ExpireDate>',
     '</PaymentCard>',
     '<Remarks>',
     '<Remark Type="FOP"><Text>CC VI4111111111111111 EXP 1227</Text></Remark>',
     '</Remarks>',
     '</TravelItinerary>',
     '</TravelItineraryReadRS>',
     '</SOAP-ENV:Body>',
     '</SOAP-ENV:Envelope>'
   ].join('');

   response.status = 200;
   response.headers['Content-Type'] = 'text/xml; charset=utf-8';
   response.body = xml;
   ```

3. In the Dashboard, set `UPSTREAM_URL` to the bucket URL and `PAN_SCAN_ENABLED` to `true`.

### 2. Send the request from Insomnia

- **Method / URL:** `POST https://api.evervault.com/functions/sabre-soap-relay/runs`
- **Auth:** Basic. Username is your Evervault App ID, password is your API key.
- **Body type:** JSON (not XML), with header `Content-Type: application/json`.
- **Body:** the handler input must be wrapped in `payload`, with the SOAP XML as an escaped string:

```json
{
  "payload": {
    "soapAction": "CreatePassengerNameRecordRQ",
    "body": "<?xml version=\"1.0\" encoding=\"UTF-8\"?><SOAP-ENV:Envelope xmlns:SOAP-ENV=\"http://schemas.xmlsoap.org/soap/envelope/\"><SOAP-ENV:Header><Security><BinarySecurityToken>DEMO-SESSION-TOKEN</BinarySecurityToken></Security></SOAP-ENV:Header><SOAP-ENV:Body><CreatePassengerNameRecordRQ><FormOfPayment><PaymentCard><Code>VI</Code><CardNumber>ev:QkTC:zEfiIm8eYlcTNBbe:AqfPPrEMkV16uUEn4kQTAVnna/sknJ8cGCmMisi1Ny89:y327ht8HFhuCnMrKGzl6nww33jKWiRw1LJf86HjZOvbMr/FYSzyS6w8HEpvpJU4:$</CardNumber><CVC>ev:QkTC:ioAwGx8xGf0n1ii+:AqfPPrEMkV16uUEn4kQTAVnna/sknJ8cGCmMisi1Ny89:9oD+F3cNJYVOsTV5lTVxKzMY7hPFOHopc8UAl7CvUK8SZA:$</CVC><ExpireDate>2027-12</ExpireDate></PaymentCard></FormOfPayment><Remarks><Remark Type=\"FOP\"><Text>CC VI ev:QkTC:zEfiIm8eYlcTNBbe:AqfPPrEMkV16uUEn4kQTAVnna/sknJ8cGCmMisi1Ny89:y327ht8HFhuCnMrKGzl6nww33jKWiRw1LJf86HjZOvbMr/FYSzyS6w8HEpvpJU4:$ EXP 987</Text></Remark></Remarks></CreatePassengerNameRecordRQ></SOAP-ENV:Body></SOAP-ENV:Envelope>"
  }
}
```

The ciphertexts above are only sample values. The request body is forwarded as is, and PutsReq
returns its canned response whatever it receives.

### 3. Expected result

The response has the function output under `result`:

```json
{
  "status": "success",
  "result": {
    "status": 200,
    "body": "<?xml …><CardNumber>ev:…:$</CardNumber> … <Text>CC VIev:…:$ EXP 1227</Text> …"
  }
}
```

- `<CardNumber>` is fully encrypted.
- `<Text>` keeps `CC VI` and `EXP 1227` in plain text, and only the card number is encrypted.
- No `4111111111111111` appears anywhere in `result.body`.

### Troubleshooting

| Symptom | Cause |
| --- | --- |
| `400 invalid-request` from the Run API | Body type is XML, or the input is not wrapped in `payload` |
| `result.error = INVALID_PAYLOAD` | `UPSTREAM_URL` is not set, or `payload.body` is not a string |
| `result.error = UPSTREAM_ERROR` | `putsreq.com` is not in the outbound allowlist, or the URL is wrong |
| `result.error = UNDECRYPTED_CIPHERTEXT` | `REJECT_CIPHERTEXT=true` is set and the request contains `ev:…:$` |
| `<Text>` not encrypted | `PAN_SCAN_ENABLED` is not `true`, or the number fails Luhn or the prefix check |

## Known limits (PoC)

- **Request side:** a Function only decrypts ciphertexts that are a whole JSON field, not ones
  embedded in the XML string. The request body is forwarded as is, so Sabre would receive the
  `ev:…` strings. A real deployment needs Relay on the request side or an explicit decrypt step.
- **Regex, not an XML parser:** only `CardNumber` and `Text` elements are handled. Unusual
  formatting (CDATA, extra whitespace inside tags) can be missed.
- **Wire format:** callers use the Run API JSON envelope, not a raw SOAP call.
