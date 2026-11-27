import { describe, expect, it } from "vitest";
import { allPass, check, contrastRatio, moveInlineCss, type RuleResult } from "../src/checker";
import * as fx from "./fixtures";

const rule = (r: RuleResult[], id: RuleResult["id"]) => r.find((x) => x.id === id)!;
const run = (files: Parameters<typeof check>[0], samples = fx.readableSamples) => check(files, samples);

describe("the good site", () => {
  it("passes every rule and is ready to ship", () => {
    const r = run(fx.good);
    expect(r.filter((x) => x.status !== "pass" && x.status !== "info")).toEqual([]);
    expect(allPass(r)).toBe(true);
  });
  it("never claims to check hand-writing", () => {
    expect(rule(run(fx.good), "hand-written").status).toBe("info");
  });
});

describe("html + css only", () => {
  it.each([
    ["script tag", fx.withScript, "about.html", 7],
    ["onclick", fx.withOnclick, "index.html", 8],
    ["javascript: link", fx.withJsUrl, "index.html", 9],
  ])("fails on a %s and names the line", (_n, files, file, line) => {
    const r = rule(run(files), "html-css-only");
    expect(r.status).toBe("fail");
    expect(r.file).toBe(file);
    expect(r.line).toBe(line);
    expect(r.message).toContain(`line ${line}`);
  });
  it("ignores the words in plain text and in comments", () => {
    expect(rule(run(fx.scriptInText), "html-css-only").status).toBe("pass");
  });
});

describe("css in a separate file", () => {
  it("warns on a <style> tag and offers to move it", () => {
    const r = rule(run(fx.styleTag), "separate-css");
    expect(r.status).toBe("warn");
    expect(r.fixable).toBe(true);
    expect(r.message).toContain("style.css");
  });
  it("warns on a style= attribute", () => {
    expect(rule(run(fx.styleAttr), "separate-css").status).toBe("warn");
  });
  it("warns when index.html has no stylesheet link", () => {
    expect(rule(run(fx.notLinked), "separate-css").status).toBe("warn");
  });
  it("doesn't count a link to a file that isn't in the project", () => {
    expect(rule(run(fx.linkedMissingFile), "separate-css").status).toBe("warn");
  });
});

describe("5+ features", () => {
  it("counts 3 and fails, skipping html/head/body/meta/link/title", () => {
    const r = rule(run(fx.fewFeatures), "features");
    expect(r.status).toBe("fail");
    expect(r.message).toMatch(/^3\/5 features/);
    expect(r.features).toEqual(["<a>", "<h1>", "<p>"]);
  });
  it("passes at exactly 5 (tags + css properties)", () => {
    const r = rule(run(fx.fiveFeatures), "features");
    expect(r.status).toBe("pass");
    expect(r.features).toEqual(["<a>", "<h1>", "<p>", "color", "padding"]);
  });
  it("counts repeats once and skips unknown properties", () => {
    const r = rule(run(fx.repeats), "features");
    expect(r.features).toEqual(["<a>", "<h1>", "<p>", "color"]);
    expect(r.status).toBe("fail");
  });
});

describe("at least 1 css feature", () => {
  it("fails on an empty style.css", () => {
    expect(rule(run(fx.emptyCss), "css-feature").status).toBe("fail");
  });
  it("fails when style.css has rules but nothing links it", () => {
    expect(rule(run(fx.unlinkedCss), "css-feature").status).toBe("fail");
  });
});

describe("at least 1 image", () => {
  it("fails with no image", () => {
    expect(rule(run(fx.noImage), "image").message).toMatch(/^add an image/);
  });
  it.each([["http", fx.httpImage], ["relative", fx.relativeImage]])("fails on a %s src and points at it", (_n, files) => {
    const r = rule(run(files), "image");
    expect(r.status).toBe("fail");
    expect(r.line).toBe(10);
  });
  it("counts an image on another page", () => {
    expect(rule(run(fx.imageOnOtherPage), "image").status).toBe("pass");
  });
});

describe("readable", () => {
  it("fails on text under 12px and finds its line", () => {
    const r = rule(run(fx.good, [...fx.readableSamples, { text: "very good", fontSize: 11, color: "rgb(0,0,0)", background: "rgb(255,255,255)" }]), "readable");
    expect(r.status).toBe("fail");
    expect(r.message).toContain("tiny font");
    expect(r).toMatchObject({ file: "index.html", line: 9 });
  });
  it("passes at exactly 12px", () => {
    expect(rule(run(fx.good, [{ text: "x", fontSize: 12, color: "rgb(0,0,0)", background: "rgb(255,255,255)" }]), "readable").status).toBe("pass");
  });
  it("fails on low contrast (light grey on white is about 2.3:1)", () => {
    const r = rule(run(fx.good, [{ text: "my cat", fontSize: 20, color: "rgb(170, 170, 170)", background: "rgb(255, 255, 255)" }]), "readable");
    expect(r.status).toBe("fail");
    expect(r.message).toContain("low contrast");
  });
  it("passes grey that clears 3:1 (#949494 is about 3.0:1)", () => {
    expect(rule(run(fx.good, [{ text: "x", fontSize: 20, color: "rgb(148, 148, 148)", background: "rgb(255, 255, 255)" }]), "readable").status).toBe("pass");
  });
  it("skips text over a background image it can't measure", () => {
    expect(rule(run(fx.good, [{ text: "x", fontSize: 20, color: "rgb(250,250,250)", background: null }]), "readable").status).toBe("pass");
  });
  it("waits (warns) before the preview has measured anything", () => {
    expect(rule(check(fx.good, null), "readable").status).toBe("warn");
  });
});

describe("contrast maths", () => {
  it("matches the wcag numbers", () => {
    expect(contrastRatio("rgb(0,0,0)", "rgb(255,255,255)")).toBeCloseTo(21, 1);
    expect(contrastRatio("rgb(119,119,119)", "rgb(255,255,255)")).toBeCloseTo(4.48, 1);
  });
  it("blends see-through text onto the background", () => {
    // 50% black on white ≈ rgb(128,128,128) ≈ 3.95:1
    expect(contrastRatio("rgba(0, 0, 0, 0.5)", "rgb(255, 255, 255)")).toBeCloseTo(3.95, 1);
  });
});

describe("move it for me", () => {
  it("cuts a <style> block into style.css and the rule then passes", () => {
    const out = moveInlineCss(fx.styleTag, "index.html");
    expect(out["index.html"]).not.toContain("<style");
    expect(out["style.css"]).toContain("h1 { color: red; }");
    expect(out["style.css"].startsWith(fx.styleTag["style.css"].trimEnd())).toBe(true);
    expect(rule(run(out), "separate-css").status).toBe("pass");
  });
  it("turns a style= attribute into a class, keeping an existing class", () => {
    const files = { ...fx.good, "index.html": fx.good["index.html"].replace("<h1>", `<h1 class="big" style="color: red; padding: 2px">`) };
    const out = moveInlineCss(files, "index.html");
    expect(out["index.html"]).toContain(`<h1 class="big moved-h1">`);
    expect(out["style.css"]).toContain(".moved-h1 {\n  color: red;\n  padding: 2px;\n}");
    expect(rule(run(out), "separate-css").status).toBe("pass");
  });
  it("adds the link when the page wasn't linked yet", () => {
    const files = { ...fx.notLinked, "index.html": fx.notLinked["index.html"].replace("<h1>", `<h1 style="color: red">`) };
    const out = moveInlineCss(files, "index.html");
    expect(out["index.html"]).toContain(`<link rel="stylesheet" href="style.css">`);
    expect(rule(run(out), "separate-css").status).toBe("pass");
  });
});
