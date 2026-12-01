// Browser end-to-end test (system Chrome via puppeteer-core). Run with: bash scripts/e2e.sh
import puppeteer from "puppeteer-core";
const BASE = process.env.CF_E2E_URL ?? "http://127.0.0.1:5174";
const SHOT = process.argv[2] ?? "e2e-result.png";
const CHROME = process.env.CHROME ?? "/usr/bin/google-chrome";
const browser = await puppeteer.launch({ executablePath: CHROME, headless: true,
  args: ["--no-sandbox", "--window-size=1700,1100"], defaultViewport: { width: 1700, height: 1100 } });
const page = await browser.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push("pageerror: " + e.message));
page.on("console", (m) => { if (m.type() === "error") errors.push("console: " + m.text()); });
page.on("dialog", (d) => d.accept());
const step = (s) => console.log("✓", s);
const text = (sel) => page.$eval(sel, (e) => e.textContent);
const waitText = (sel, re, timeout = 15000) => page.waitForFunction(
  (sel, src) => [...document.querySelectorAll(sel)].some((e) => new RegExp(src).test(e.textContent)), { timeout }, sel, re.source);
const clickButton = async (re) => {
  const ok = await page.evaluate((src) => {
    const b = [...document.querySelectorAll("button")].find((x) => new RegExp(src).test(x.textContent) && !x.disabled);
    if (b) b.click(); return !!b;
  }, re.source);
  if (!ok) throw new Error("button not found: " + re);
};

await page.goto(BASE + "/");
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: "networkidle0" });
step("page loaded");

const stage = (name) => clickButton(new RegExp("^\\d" + name));
// the dev server may reload once on first visit (dependency pre-bundling), which autosaves again: retry
for (let i = 0; i < 3 && !(await page.$(".start .tile")); i++) {
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: "networkidle0" });
  await page.waitForSelector(".start .tile", { timeout: 5000 }).catch(() => {});
}
await page.waitForSelector(".start .tile", { timeout: 1000 });
step("first visit: start screen offers templates");
await clickButton(/RLC ringing/);
await stage("Check");
await waitText(".panel h3", /ERC\s*clean/);
step("RLC template loaded, live ERC clean");

await stage("Simulate");
await clickButton(/^Run transient/);
await page.waitForSelector(".meas tbody tr", { timeout: 20000 });
const meas = await page.$$eval(".meas tbody tr", (rows) => rows.map((r) => r.innerText.replace(/\s+/g, " ")));
console.log("  scope:", meas);
const out = meas.find((r) => r.includes("v(out)"));
if (!out || !/5\.0\d*kHz/.test(out)) throw new Error("expected ~5.03 kHz ringing on v(out)");
const os = Number(out.match(/([\d.]+) %$/)?.[1]);
if (!(os > 85 && os < 95)) throw new Error("overshoot should be ~90.5 %, got " + os);
step(`scope: ringing 5.0x kHz, overshoot ${os} % (theory 90.5 %)`);
await page.screenshot({ path: SHOT.replace(".png", "-scope.png") });

// cursors: click at 1st and 3rd division
const scr = await (await page.$(".scope-screen")).boundingBox();
await page.mouse.click(scr.x + 50, scr.y + 100);
await page.keyboard.down("Shift"); await page.mouse.click(scr.x + 150, scr.y + 100); await page.keyboard.up("Shift");
await waitText(".scope .small", /Δt = 400µs/);
step("cursors A/B placed, Δt = 400µs");

await stage("Draft");
await clickButton(/^Create project$/);
await page.waitForSelector(".versions li");
step("project created, v1 saved: " + (await text(".versions li")).replace(/\s+/g, " ").slice(0, 80));

// edit circuit name -> dirty -> save v2
const nameInput = await page.$(".inspector input");
await nameInput.click({ clickCount: 3 }); await nameInput.type("RLC ringing (edited)"); await page.keyboard.press("Enter");
await waitText(".dirty", /unsaved/);
await page.type(".msg", "renamed");
await clickButton(/^Save version$/);
await page.waitForFunction(() => document.querySelectorAll(".versions li").length === 2);
if (await page.$(".dirty")) throw new Error("still dirty after save");
step("edited + saved v2: " + (await text(".versions li")).replace(/\s+/g, " ").slice(0, 60));

await clickButton(/^load$/);
await page.waitForFunction(() => document.querySelector(".inspector input")?.value === "RLC ringing");
step("loaded v1 back (name restored)");

await page.reload({ waitUntil: "networkidle0" });
await waitText("header", /RLC ringing/);
await page.waitForSelector(".versions li");
step("after reload: project link + autosave restored");

// break a wire -> ERC error highlighted on part L1
await stage("Check");
const cv = await (await page.$("svg.canvas")).boundingBox();
await page.mouse.click(cv.x + 460, cv.y + 260);  // wire w3 (L1 -> C1)
await page.keyboard.press("Delete");
await waitText(".panel h3", /ERC\s*\d+ error/);
const errPart = await page.$$eval(".part.erc-error .part-id", (els) => els.map((e) => e.textContent));
console.log("  ERC:", (await page.$$eval(".issue.error", (e) => e.map((x) => x.textContent))).join(" | "));
if (!errPart.includes("L1") || !errPart.includes("C1")) throw new Error("L1+C1 not highlighted: " + errPart);
const partsLeft = await page.$$eval(".part .part-id", (els) => els.map((e) => e.textContent));
if (!partsLeft.includes("C1")) throw new Error("click deleted C1 instead of the wire");
step("deleted wire L1-C1 (parts intact) -> ERC open_net, L1 + C1 highlighted on canvas");
await page.screenshot({ path: SHOT });

await page.keyboard.down("Control"); await page.keyboard.press("z"); await page.keyboard.up("Control");
await waitText(".panel h3", /ERC\s*clean/);
step("undo -> ERC clean again");

// ---- breadboard view (weeks 9-10): example layout matches; faults are caught live
await clickButton(/^File$/);
await clickButton(/^New from template/);
await clickButton(/RC low-pass step/);
await stage("Check");
await clickButton(/^Breadboard/);
await waitText(".bb-panel h3", /matches schematic/);
step("RC example: breadboard matches schematic");
const svgBox = await (await page.$("svg.bb")).boundingBox();
const k = svgBox.width / (await page.$eval("svg.bb", (s) => s.viewBox.baseVal.width)); // board scales to fit
const holeXY = (col, rowY) => ({ x: svgBox.x + k * (32 + col * 16), y: svgBox.y + k * (1.2 * 16 + rowY * 16) });
let hp = holeXY(12, 4.5); // c12
await page.mouse.move(hp.x, hp.y);
await waitText(".bb-status", /c12 · 5 connected holes/);
hp = holeXY(10, 2.5); // a10: jumper from T+ -> net "in"
await page.mouse.move(hp.x, hp.y);
await waitText(".bb-status", /net in/);
step("hover: a strip shows its connected holes and schematic net");

// drag the ground jumper's end from a20 to a21 -> open on net 0
const j2 = (await page.$$(".bb-wire .wire-hit"))[1];
const j2box = await j2.boundingBox();
await page.mouse.click(j2box.x + j2box.width / 2, j2box.y + 2);
await page.waitForSelector(".bb-wire.selected .grip");
const from = holeXY(20, 2.5), to = holeXY(21, 2.5);
await page.mouse.move(from.x, from.y); await page.mouse.down();
await page.mouse.move(to.x, to.y, { steps: 4 }); await page.mouse.up();
await waitText(".bb-panel .issue.error", /net "0" is broken/);
step("dragged ground jumper one column off -> open on net 0 reported");
await page.screenshot({ path: SHOT.replace(".png", "-breadboard.png") });
await page.keyboard.down("Control"); await page.keyboard.press("z"); await page.keyboard.up("Control");
await waitText(".bb-panel h3", /matches schematic/);
step("undo -> matches again");

// rail mode "not sure": a layout entirely on the left half needs no confirmation
const railSel = (await page.$$(".bb-panel select"))[1];
await railSel.select("unknown");
await waitText(".bb-panel h3", /matches schematic/);
step("rail mode unknown: layout on one half of the rails needs no confirmation");

// delete C1 on the breadboard -> back in the tray; place it again by clicking two holes
for (const p of await page.$$(".bb-part")) {
  const label = await p.$eval(".bb-part-id", (e) => e.textContent);
  if (label.startsWith("C1")) { const b = await (await p.$(".body")).boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); }
}
await page.keyboard.press("Delete");
await waitText(".bb-panel h3", /2\/3 placed/);
await clickButton(/^C1$/);
for (const [col, ry] of [[15, 6.5], [20, 6.5]]) { const q = holeXY(col, ry); await page.mouse.click(q.x, q.y); }
await waitText(".bb-panel h3", /matches schematic/);
step("removed C1, re-placed it from the tray at e15-e20 -> matches");

if (errors.length) { console.log("BROWSER ERRORS:\n" + errors.join("\n")); process.exitCode = 1; }
else console.log("no browser console errors");
await browser.close();
