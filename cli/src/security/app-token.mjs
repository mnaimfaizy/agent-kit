// The reporting App's short-lived token for the local publisher: the signed
// proof that asks for it, the one request, and its revocation. Nothing here is
// written, printed or put into an error.
// See ADR 0075

import { createPrivateKey, sign } from "node:crypto";

import { githubApi } from "./publisher.mjs";

/** What a delivery needs of the destination, by the names of GitHub's reference. */
export const TOKEN_PERMISSIONS = Object.freeze({
  administration: "read",
  contents: "write",
  issues: "write",
  metadata: "read",
  repository_hooks: "read",
});

// GitHub refuses a proof that lives longer than ten minutes, and advises to date
// it a minute back for clocks that differ.
const BACK_S = 60;
const LIFE_S = 9 * 60;
// GitHub does not promise a length.
const USABLE = /^ghs_[\x21-\x7e]+$/;

const encoded = (value) => Buffer.from(JSON.stringify(value), "utf8").toString("base64url");

/** The App's JSON Web Token, or a throw for anything but an RSA private key. */
function appProof({ app, key, now }) {
  const rsa = createPrivateKey(key);
  if (rsa.asymmetricKeyType !== "rsa") throw new Error("the key is not an RSA key");
  const at = Math.floor(now / 1000);
  const claims = { iat: at - BACK_S, exp: at + LIFE_S, iss: app };
  const said = `${encoded({ alg: "RS256", typ: "JWT" })}.${encoded(claims)}`;
  return `${said}.${sign("sha256", Buffer.from(said, "ascii"), rsa).toString("base64url")}`;
}

/**
 * Asks once for a token that reaches the destination alone. It never throws.
 * `token` is null without a usable one; with `isGood` false it may only be revoked.
 * @param {{ app: number, installation: number, destination: number, key: Buffer, now: number, fetch: typeof globalThis.fetch }} options
 *   `key` is the text of the App's private key
 * @returns {Promise<{ token: string | null, isGood: boolean }>}
 */
export async function requestToken({ app, installation, destination, key, now, fetch }) {
  try {
    const { status, body } = await githubApi({ token: appProof({ app, key, now }), fetch }).request(
      {
        method: "POST",
        path: `/app/installations/${installation}/access_tokens`,
        body: { repository_ids: [destination], permissions: TOKEN_PERMISSIONS },
      },
    );
    const token = body?.token;
    if (typeof token !== "string" || !USABLE.test(token)) return { token: null, isGood: false };
    return { token, isGood: status === 201 };
  } catch {
    return { token: null, isGood: false };
  }
}

/**
 * Asks GitHub once to end the token. It never throws.
 * @param {{ token: string, fetch: typeof globalThis.fetch }} options
 * @returns {Promise<boolean>} whether GitHub said that it did
 */
export async function revokeToken({ token, fetch }) {
  try {
    const { status } = await githubApi({ token, fetch }).request({
      method: "DELETE",
      path: "/installation/token",
    });
    return status === 204;
  } catch {
    return false;
  }
}
