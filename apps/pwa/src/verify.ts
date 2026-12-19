import { importJWK, jwtVerify, decodeProtectedHeader, type JWK } from "jose";
import type { Alert, Provenance } from "../../../packages/protocol/src/index.ts";

type Directive = {
  leg: string;
  cells: Record<string, number>;
  exp: number;
  seq: number;
};

export class Verifier {
  keys = new Map<string, CryptoKey>();
  legs = new Map<string, Directive>();
  seen = new Map<string, number>();
  expires = 0;
  constructor(
    private root: JWK,
    private fetchKeys: () => Promise<string>,
    private allowedProvenance: Provenance[] = ["LIVE", "SIMULATED"],
  ) {}

  async refresh() {
    const { payload } = await jwtVerify(
      await this.fetchKeys(),
      await importJWK(this.root, "ES256"),
      { algorithms: ["ES256"], issuer: "ambupath", typ: "ambupath-keys+jws" },
    );
    const next = new Map<string, CryptoKey>();
    for (const k of payload.keys as JWK[])
      next.set(k.kid!, (await importJWK(k, "ES256")) as CryptoKey);
    this.keys = next;
    this.expires = Date.now() + 30000;
  }

  async check(jws: string, hot: boolean) {
    const { kid } = decodeProtectedHeader(jws);
    if (!kid) throw Error("Missing key");
    if (!this.keys.has(kid) || Date.now() > this.expires) await this.refresh();
    const key = this.keys.get(kid);
    if (!key) throw Error("Untrusted key");
    const { payload: p } = await jwtVerify(jws, key, {
      algorithms: ["ES256"],
      typ: hot ? "ambupath-hot+jws" : "ambupath-alert+jws",
      issuer: "ambupath",
      requiredClaims: ["jti", "iat", "exp", "leg"],
    });
    if (
      !this.allowedProvenance.includes(p.provenance as Provenance) ||
      typeof p.leg !== "string" ||
      !p.jti ||
      this.seen.has(p.jti) ||
      p.iat! > Date.now() / 1000 + 5
    )
      throw Error("Rejected message");
    this.seen.set(p.jti, p.exp!);
    for (const [id, exp] of this.seen)
      if (exp < Date.now() / 1000) this.seen.delete(id);
    if (hot) {
      const prev = this.legs.get(p.leg);
      if (!prev || prev.seq < Number(p.seq))
        this.legs.set(p.leg, p as unknown as Directive);
      return null;
    }
    const d = this.legs.get(p.leg);
    if (
      !d ||
      d.exp < Date.now() / 1000 ||
      !["A1", "A2", "A3", "CLEAR"].includes(String(p.stage))
    )
      throw Error("Inactive leg");
    return p as unknown as Alert & { jti: string };
  }

  cadence(gh: string) {
    return Math.min(
      ...Array.from(this.legs.values())
        .filter((d) => d.exp > Date.now() / 1000 && d.cells[gh])
        .map((d) => d.cells[gh]),
    );
  }
}

export async function verifier(
  allowedProvenance: Provenance[] = ["LIVE", "SIMULATED"],
) {
  const root = await (await fetch("/api/v1/root-key")).json();
  const cached = localStorage.getItem("ap-root");
  if (cached && cached !== JSON.stringify(root))
    throw Error(
      "Server identity changed. Verify the installation before clearing the saved key.",
    );
  localStorage.setItem("ap-root", JSON.stringify(root));
  return new Verifier(
    root,
    async () => (await (await fetch("/api/v1/alert-keys")).json()).jws,
    allowedProvenance,
  );
}
