import { setTimeout as sleep } from "node:timers/promises";

export async function postCalibrationCost(request, { partId, quantity, buffer, timeout }, wait = sleep) {
  const options = {
    timeout,
    multipart: {
      file: { name: partId, mimeType: "model/stl", buffer },
      qty: String(quantity),
      material_class: "polymer",
      units: "mm",
    },
  };
  const retries = [];
  const submit = () => request.post("/api/proxy/validate/cost", options);
  let response = await submit();
  while (response.status() === 429 && retries.length < 2) {
    const body = await response.json().catch(() => null);
    if (body?.code !== "org_at_capacity" && body?.code !== "server_busy") break;
    const seconds = response.headers()["retry-after"];
    if (!/^[1-9]\d?$/.test(seconds) || Number(seconds) > 30) break;
    retries.push(body.code);
    await wait(Number(seconds) * 1000);
    response = await submit();
  }
  return { response, retries };
}
