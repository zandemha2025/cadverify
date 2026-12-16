// Only the signed loopback harness supplies generated exports. Use the ordinary file picker and controls.
export async function attachExport(p, file) {
  await p.getByRole("combobox", { name: /^Source/ }).selectOption(file.source);
  const name = file.source + "-export." + file.format;
  await p.getByLabel(/^Choose file/).setInputFiles({
    name,
    mimeType: file.format === "json" ? "application/json" : "text/csv",
    buffer: Buffer.from(file.content),
  });
  await p.getByText(name, { exact: true }).waitFor();
  await p.getByRole("textbox", { name: /^Exported at/ }).fill(file.as_of);
  await p.getByRole("textbox", { name: /^Cursor/ }).fill(file.cursor);
  await p.getByRole("spinbutton", { name: /^Expected rows/ }).fill(String(file.expected_rows));
  await p.getByRole("textbox", { name: /^Allowed facilities/ }).fill(file.allowed_sites.join("\n"));
  await p.getByRole("checkbox", { name: /This export includes/ }).setChecked(file.complete);
}

export async function uploadPracticeExport({ p, req, rec }, source) {
  const { status, data } = await req(p, "imports/samples/" + source);
  rec(
    source + " fixture is marked before upload",
    status === 200 && data.source === source && data.training === true &&
      data.complete === true && data.content.includes("ScaleCAD practice only"),
  );
  await attachExport(p, data);
  await p.getByText("This draft is marked as fictional.").waitFor();
  return data;
}
