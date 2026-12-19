import { strict as assert } from "node:assert";
import { db, init, redis, verifyAudit } from "../apps/server/src/storage.ts";
import { Journeys } from "../apps/server/src/journeys.ts";
import { fleet } from "../infra/seeds/delhi.ts";
import {
  ended,
  scenarioNames,
  type Alert,
} from "../packages/protocol/src/index.ts";
import { mkdirSync, writeFileSync } from "node:fs";
assert.equal(
  process.env.PGDATABASE,
  "ambupath_scenarios",
  "Use the dedicated scenario database",
);
const results = [];
try {
  const j = new Journeys(await init());
  const { id } = (
    await db.query("SELECT id FROM users WHERE role='SIM_OPERATOR' LIMIT 1")
  ).rows[0];
  for (const [idx, name] of scenarioNames.entries()) {
    const n = idx + 1,
      events: Alert[] = [];
    let degraded = false;
    j.emit = async (t, a) => {
      events.push(a);
      if (t.degraded) assert.ok(!["A2", "A3"].includes(a.stage));
    };
    const t = await j.create(id, { scene: 0 }, fleet[0].id, true, n, 42);
    const phases = new Set<string>();
    for (let step = 0; step < 800 && !ended(t.phase); step++) {
      phases.add(t.phase);
      await j.advance(t);
      assert.equal(t.paused, false);
      degraded ||= t.degraded;
    }
    assert.equal(t.phase, "CLOSED");
    assert.equal(t.ack, "ACCEPTED");
    assert.equal(phases.size, 5);
    if (n === 1)
      for (const stage of ["A1", "A2", "A3", "CLEAR"])
        assert.ok(events.find((a) => a.stage === stage));
    if (n === 4) assert.ok(events.some((e) => e.dir === "CROSS"));
    if (n === 5)
      assert.ok(
        t.timeline.some((line) => line.text.includes("Alternative route")),
      );
    if (n === 6 || n === 7) assert.ok(degraded);
    if (n === 7) assert.ok(t.sms >= 3);
    if (n === 9 || n === 10)
      assert.ok(t.timeline.some((line) => line.text.includes("rejected")));
    if (n === 11) assert.ok(t.convoy && t.convoy.s > 0);
    if (n === 12) assert.equal(t.declined.length, 1);
    if (n === 13) assert.ok(t.load && t.load.ticks > 0);
    if (n === 15) assert.equal(events.length, 0);
    const result = {
      scenario: n,
      name,
      seed: t.seed,
      elapsed: t.elapsed,
      closed: t.phase,
      counts: t.counts,
      driverEvents: events.length,
      sms: t.sms,
    };
    results.push(result);
    console.log(n, name, t.phase, t.elapsed);
  }
  const audit = await verifyAudit();
  assert.equal(audit.valid, true);
  mkdirSync(".artifacts", { recursive: true });
  writeFileSync(
    ".artifacts/journeys.json",
    JSON.stringify(
      {
        notice: "Simulation results are model-conditional.",
        provenance: "SIMULATED",
        auditEntries: audit.count,
        results,
      },
      null,
      2,
    ),
  );
} finally {
  if (redis.isOpen) await redis.quit();
  await db.end();
}
