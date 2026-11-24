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

await page.select("header select", "rlc");
await waitText(".panel h3", /ERC\s*clean/);
step("RLC example loaded, live ERC clean");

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

if (errors.length) { console.log("BROWSER ERRORS:\n" + errors.join("\n")); process.exitCode = 1; }
else console.log("no browser console errors");
await browser.close();
