// The store signing key and the digital signature on the PDF
import { Buffer } from "node:buffer";
import forge from "npm:node-forge@1.3.1";
import { pdflibAddPlaceholder } from "npm:@signpdf/placeholder-pdf-lib@3.2.4";
import { SignPdf } from "npm:@signpdf/signpdf@3.2.4";
import { P12Signer } from "npm:@signpdf/signer-p12@3.2.4";

export async function makeKey(businessId: string) {
  // WebCrypto makes the key quickly; forge only wraps it in a certificate
  const pair = await crypto.subtle.generateKey({ name: "RSASSA-PKCS1-v1_5", modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: "SHA-256" }, true, ["sign", "verify"]);
  const pem = (label: string, b: ArrayBuffer) => `-----BEGIN ${label}-----\n${Buffer.from(b).toString("base64").replace(/(.{64})/g, "$1\n").trimEnd()}\n-----END ${label}-----`;
  const priv = forge.pki.privateKeyFromPem(pem("PRIVATE KEY", await crypto.subtle.exportKey("pkcs8", pair.privateKey)));
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(pem("PUBLIC KEY", await crypto.subtle.exportKey("spki", pair.publicKey)));
  cert.serialNumber = "01" + forge.util.bytesToHex(forge.random.getBytesSync(8));
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 10 * 365 * 864e5);
  // Latin letters only: Hebrew in the certificate name breaks verification in some PDF readers. The Hebrew name is on the receipt itself.
  const attrs = [{ name: "commonName", value: `Elyashop ${businessId}` }, { name: "organizationName", value: "Elyashop" }, { type: "2.5.4.5", value: businessId }] as any;
  cert.setSubject(attrs); cert.setIssuer(attrs);
  cert.setExtensions([{ name: "basicConstraints", cA: false }, { name: "keyUsage", digitalSignature: true, nonRepudiation: true, critical: true }]);
  cert.sign(priv, forge.md.sha256.create());
  const p12 = forge.pkcs12.toPkcs12Asn1(priv, [cert], "elyashop", { algorithm: "aes256", count: 2048 });
  return forge.util.encode64(forge.asn1.toDer(p12).getBytes());
}

export async function sign(pdf: any, p12: string) {
  pdflibAddPlaceholder({ pdfDoc: pdf, reason: "Receipt", contactInfo: "elyashop.service@gmail.com", name: "Elyashop", location: "Israel", signatureLength: 8192 });
  const bytes = await pdf.save({ useObjectStreams: false });
  return await new SignPdf().sign(Buffer.from(bytes), new P12Signer(Buffer.from(p12, "base64"), { passphrase: "elyashop" }));
}
