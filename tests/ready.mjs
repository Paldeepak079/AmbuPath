const url = (process.env.BASE_URL || "http://127.0.0.1:4173") + "/api/v1/ready";
let ready = false;
for (let i = 0; i < 90; i++) {
  try {
    if ((await fetch(url, { signal: AbortSignal.timeout(5000) })).ok) {
      ready = true;
      break;
    }
  } catch {}
  await new Promise((ok) => setTimeout(ok, 2000));
}
if (!ready) throw Error("AmbuPath services did not become ready at " + url);
console.log("Ready", url);
