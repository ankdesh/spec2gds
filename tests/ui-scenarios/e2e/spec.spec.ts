import { writeFileSync, readFileSync, existsSync } from "node:fs";
import { test, expect, newSpec, openSpec, type Stack } from "./fixtures.js";
import type { Page, Locator } from "@playwright/test";
import { documentImports } from "./import_flow.js";

documentImports();

test("renames the Spec through its authoring control and retains the title after reopen", async ({ page, stack }) => {
  await newSpec(page, stack);
  const before = await stack.snapshot();
  await page.locator(".spec-cover").getByRole("button", { name: "Options for Spec", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit name", exact: true }).click();
  await page.getByLabel("Spec name", { exact: true }).fill("Released Spec 1.0");
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Released Spec 1.0", exact: true })).toBeVisible();
  const after = await stack.snapshot();
  expect(after.document_id).toBe(before.document_id);
  expect(after.narrative.title).toBe("Released Spec 1.0");
  expect(JSON.parse(stack.archive(stack.path())["document/document.json"]).title).toBe("Released Spec 1.0");
  await openSpec(page, stack);
  await expect(page.getByRole("heading", { name: "Released Spec 1.0", exact: true })).toBeVisible();
});

test("@editing-fixes identifies empty Components and opens existing Circuit implementations", async ({ page, browser, stack }) => {
  await stack.start("circuit");
  await stack.start("circuit-ui");
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "implementation_navigation" });
  await stack.commit([
    { type: "create_entity", kind: "component", name: "Empty Component", entity_id: "empty_component" },
    { type: "create_entity", kind: "design", name: "Ready Design", entity_id: "ready_design" },
  ], created);
  await openSpec(page, stack);
  const component = page.locator('[data-source-target-id="empty_component"]').first();
  await expect(component.getByText("Component · Empty", { exact: true })).toBeVisible();
  const reader = await browser.newPage();
  await reader.goto(page.url());
  const empty = reader.getByRole("heading", { name: "Empty Component", exact: true });
  await expect(empty).toBeVisible();
  await empty.dblclick();
  await expect(reader.getByRole("status").filter({ hasText: "Select Begin editing to make changes." })).toBeVisible();
  await reader.close();
  const design = page.locator('[data-source-target-id="ready_design"]').first();
  await expect(design.getByText("Design · Circuit", { exact: true })).toBeVisible();
  const opened = page.waitForEvent("popup");
  await design.getByRole("heading", { name: "Ready Design", exact: true }).dblclick();
  await expect((await opened).getByTestId("circuit-canvas")).toBeVisible();
});

test("manual authoring: readable names, individual ports and explicit verification", async ({ page, stack }) => {
  await newSpec(page, stack);
  await page.locator("#components").locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add component…", exact: true }).click();
  await page.getByLabel("Component name").fill("Readable pass-through");
  await page.getByRole("button", { name: "Create component", exact: true }).click();
  await expect.poll(async () => (await stack.snapshot()).components.length).toBe(1);
  const ref = (await stack.snapshot()).components[0].ref;
  const component = page.locator(`#component-${ref.entity_id.replaceAll("_", "-")}`);
  await component.getByRole("button", { name: "Options for Ports", exact: true }).click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Paste rows", exact: true })).toHaveCount(0);
  await page.getByRole("menu").getByRole("menuitem", { name: "Add port", exact: true }).click();
  const portDraft = component.locator(".spec-port-editor");
  for (const [name, direction, description] of [["a", "in", "Input"], ["y", "out", "Output"]]) {
    await portDraft.getByLabel("Port ID", { exact: true }).fill(name);
    await portDraft.getByLabel("Direction", { exact: true }).selectOption(direction);
    await portDraft.getByLabel("Range", { exact: true }).fill("7:0");
    await portDraft.getByLabel("Description", { exact: true }).fill(description);
    await portDraft.getByRole("button", { name: name === "a" ? "Save and add another" : "Save to Spec", exact: true }).click();
    if (name === "a") await expect(portDraft.getByLabel("Port ID", { exact: true })).toHaveValue("");
  }
  await expect(component.locator(".spec-port-row")).toHaveCount(2);
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add SystemVerilog section…", exact: true }).click();
  await component.locator(".cm-content").fill("assign y = a;");
  await component.getByRole("button", { name: "Add section", exact: true }).click();
  await expect(component).not.toContainText("RTL implementation missing");
  await expect(component.locator(".spec-validation-badge")).toHaveCount(0);
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Verify Component", exact: true }).click();
  await expect(page.locator(".app-toast")).toContainText("Lint passed");
  await expect(page.locator(".utility-sidebar")).toHaveCount(0);
  await expect(component.getByText("Interface preview (read-only)", { exact: true })).toBeVisible();
  const beforeTheme = (await stack.snapshot()).source_revision_hash;
  for (const [theme, canvas] of [["clean", "#f7f9fc"], ["obsidian", "#09090b"]]) {
    if (await page.locator("html").getAttribute("data-theme") !== theme) {
      await page.getByRole("button", { name: /Switch theme/ }).click();
    }
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    await expect.poll(async () => component.locator(".spec-topology-card__preview img").evaluate(async image =>
      fetch((image as HTMLImageElement).src).then(response => response.text()))).toContain(`.canvas-background{fill:${canvas}}`);
    for (const [width, height] of [[1440, 900], [1024, 768], [560, 760]]) {
      await page.setViewportSize({ width, height });
      const compact = component.locator(".spec-port-description-compact").first();
      if (await compact.isVisible()) {
        // Theme changes can leave the port table below the current viewport.
        await compact.scrollIntoViewIfNeeded();
        if (!(await compact.evaluate(element => (element as HTMLDetailsElement).open))) await compact.locator("summary").click();
        await expect(compact.locator("p")).toHaveText("Input");
        await expect(compact.locator("p")).toBeVisible();
        await expect(component.getByRole("rowheader", { name: "a", exact: true })).toBeInViewport();
      }
      await page.screenshot({ path: test.info().outputPath(`spec-${theme}-${width}.png`), fullPage: true });
    }
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  expect((await stack.snapshot()).source_revision_hash).toBe(beforeTheme);
  await component.locator(".spec-sv-section").getByRole("button", { name: "Options for SystemVerilog", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit", exact: true }).click();
  await component.locator(".cm-content").fill("assign y = ;");
  await component.locator(".spec-sv-section").getByRole("button", { name: "Save to Spec", exact: true }).click();
  expect((await stack.snapshot()).entity_sections[0].content).toContain("assign y = ;");
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Verify Component", exact: true }).click();
  await expect(component.locator(".spec-hardware-controls [role=status]")).toHaveCount(0);
  await expect(page.locator(".app-toast")).toContainText("Lint failed. Your saved text is preserved.");
  await expect(page.locator(".app-toast")).not.toContainText("Use Verify Component");
  await page.screenshot({ path: test.info().outputPath("verification-failed.png"), fullPage: true });
  await openSpec(page, stack);
  await expect(component.locator(".spec-sv-source")).toContainText("assign y = ;");
});

test("manual authoring: repeated ports, duplication and deletion retain saved rows", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  await component.getByRole("button", { name: "Options for Ports", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add port", exact: true }).click();
  let draft = component.locator(".spec-port-editor");
  await expect(draft.getByLabel("Range", { exact: true })).toHaveValue("0:0");
  await draft.getByLabel("Port ID").fill("a");
  await draft.getByRole("button", { name: "Save and add another", exact: true }).click();
  await expect(draft.getByLabel("Port ID")).toHaveValue("");
  await draft.getByLabel("Port ID").fill("clk");
  await draft.getByLabel("Range", { exact: true }).fill("");
  await draft.getByRole("button", { name: "Save to Spec", exact: true }).click();
  const row = component.locator(".spec-port-row").filter({ has: page.getByRole("rowheader", { name: "a", exact: true }) });
  await row.getByRole("button", { name: "Options for port a", exact: true }).click();
  await page.getByRole("menuitem", { name: "Duplicate", exact: true }).click();
  draft = component.locator(".spec-port-editor");
  await expect(draft.getByLabel("Port ID")).toHaveValue("a_2");
  await draft.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(component.locator(".spec-port-row")).toHaveCount(3);
  page.once("dialog", dialog => dialog.accept());
  await component.locator(".spec-port-row").filter({ has: page.getByRole("rowheader", { name: "a_2", exact: true }) }).getByRole("button", { name: "Options for port a_2", exact: true }).click();
  await page.getByRole("menuitem", { name: "Delete port", exact: true }).click();
  await expect(component.locator(".spec-port-row")).toHaveCount(2);
  const saved = (await stack.snapshot()).components[0].ports;
  expect(saved.map((port: any) => port.name)).toEqual(["a", "clk"]);
  expect(saved.find((port: any) => port.name === "clk").width).toBe(1);
});

async function addComponent(page: Page, stack: Stack): Promise<Locator> {
  const section = page.locator("#components");
  await section.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add component…" }).click();
  await page.getByLabel("Component name").fill("counter");
  await page.getByRole("button", { name: "Create component" }).click();
  await expect.poll(async () => (await stack.snapshot()).components.length).toBe(1);
  const ref = (await stack.snapshot()).components[0].ref;
  const component = page.locator(`#component-${ref.entity_id.replaceAll("_", "-")}`);
  await expect(component).toBeVisible();
  return component;
}
async function portDraft(component: Locator, family = "wire"): Promise<Locator> {
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await component.page().getByRole("menu").getByRole("menuitem", { name: `Add ${family} port…` }).click();
  return component.locator(".spec-port-editor");
}
async function editText(component: Locator, text: string): Promise<void> {
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await component.page().getByRole("menu").getByRole("menuitem", { name: "Edit text…" }).click();
  await component.getByLabel("Component explanation").fill(text);
}

test("@smoke keeps compact document menus aligned, accessible, and above sticky port cells", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const ref = (await stack.snapshot()).components[0].ref;
  await stack.commit(["a", "b", "y"].map(name => ({
    type: "add_component_port", component: ref,
    port: { name, family: "wire", direction: name === "y" ? "out" : "in", range: "15:0", description: `Port ${name}` },
  })));
  await openSpec(page, stack);
  const saved = (await stack.snapshot()).source_revision_hash;
  const trigger = component.getByRole("button", { name: "Options for port a", exact: true });
  for (const theme of ["obsidian", "clean"]) {
    if (await page.locator("html").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /Switch theme/ }).click();
    for (const width of [390, 800, 1440, 1728]) {
      await page.setViewportSize({ width, height: 900 });
      await trigger.scrollIntoViewIfNeeded();
      const size = width <= 620 ? 44 : 28;
      await expect(trigger).toHaveCSS("width", `${size}px`);
      await expect(trigger).toHaveCSS("height", `${size}px`);
      await expect(trigger).toHaveText("▾");
      for (const name of ["Options for Spec", "Options for Components", "Options for Ports", "Options for circuit preview", "Options for port a"]) {
        await expect(page.getByRole("button", { name, exact: true }).locator("span")).toHaveCSS("font-size", "12px");
      }
      const cell = trigger.locator("xpath=ancestor::td[1]");
      expect((await cell.boundingBox())!.width).toBeLessThan(100);
      await expect(trigger.locator("..")).toHaveCSS("justify-content", "flex-end");
      await trigger.focus();
      await expect(page.getByRole("tooltip", { name: "Options for port a", exact: true })).toBeVisible();
      await trigger.press("Escape");
      await expect(page.getByRole("tooltip", { name: "Options for port a", exact: true })).toHaveCount(0);
      await trigger.press("ArrowDown");
      const menu = page.getByRole("menu", { name: "Options for port a", exact: true });
      await expect(menu.getByRole("menuitem", { name: "Edit", exact: true })).toBeFocused();
      if (width <= 620) await expect(menu.getByRole("menuitem", { name: "Edit", exact: true })).toHaveCSS("min-height", "44px");
      const deleteContrast = await menu.getByRole("menuitem", { name: "Delete port", exact: true }).evaluate(button => {
        const luminance = (color: string) => {
          const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => value / 255)
            .map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
          return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
        };
        const foreground = luminance(getComputedStyle(button).color);
        const background = luminance(getComputedStyle(button.closest("[role=menu]")!).backgroundColor);
        return (Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05);
      });
      expect(deleteContrast).toBeGreaterThanOrEqual(4.5);
      const bounds = (await menu.boundingBox())!;
      expect(bounds.x).toBeGreaterThanOrEqual(0);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(width);
      expect(bounds.y).toBeGreaterThanOrEqual(0);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(900);
      // Hit testing detects menus obscured by another row's sticky action cell.
      expect(await menu.evaluate(element => {
        const box = element.getBoundingClientRect();
        return [0.25, 0.5, 0.75].every(fraction => element.contains(document.elementFromPoint(box.right - 8, box.top + box.height * fraction)));
      })).toBe(true);
      await page.screenshot({ path: test.info().outputPath(`compact-menu-${theme}-${width}.png`) });
      await menu.getByRole("menuitem", { name: "Edit", exact: true }).press("End");
      await expect(menu.getByRole("menuitem", { name: "Delete port", exact: true })).toBeFocused();
      await menu.getByRole("menuitem", { name: "Delete port", exact: true }).press("Escape");
      await expect(menu).toHaveCount(0);
      await expect(trigger).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    }
  }
  await trigger.click();
  await page.getByRole("link", { name: "Spec Editor", exact: true }).click();
  await expect(page.getByRole("menu", { name: "Options for port a", exact: true })).toHaveCount(0);
  expect((await stack.snapshot()).source_revision_hash).toBe(saved);
});

test.describe("touch document menus", () => {
  test.use({ hasTouch: true });
  test("@smoke uses touch targets for compact document menus on wide screens", async ({ page, stack }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await newSpec(page, stack);
    const trigger = page.getByRole("button", { name: "Options for Components", exact: true });
    await expect(trigger).toHaveCSS("width", "44px");
    await expect(trigger).toHaveCSS("height", "44px");
    await trigger.tap();
    const menu = page.getByRole("menu", { name: "Options for Components", exact: true });
    await expect(menu.getByRole("menuitem", { name: "Add component…", exact: true })).toHaveCSS("min-height", "44px");
    await page.screenshot({ path: test.info().outputPath("compact-menu-wide-touch.png") });
    await menu.getByRole("menuitem", { name: "Add component…", exact: true }).tap();
    await expect(page.getByLabel("Component name", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).tap();
    expect((await stack.snapshot()).components).toHaveLength(0);
  });
});

test("@smoke creates a Component and wire port through the UI and reopens saved source", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const initial = await stack.snapshot();
  const draft = await portDraft(component);
  await draft.getByLabel("Port ID").fill("count");
  await draft.getByLabel("Direction").selectOption("out");
  await draft.getByLabel("Range").fill("31:0");
  await draft.getByLabel("Description").fill("Current count");
  await draft.getByRole("button", { name: "Save to Spec" }).click();
  await expect(component.locator(".spec-port-row")).toContainText("Current count");
  const saved = await stack.snapshot();
  expect(saved.components[0].ref).toEqual(initial.components[0].ref);
  expect(saved.components[0].ports[0]).toMatchObject({ name: "count", direction: "out", range: "31:0", width: "[31:0]" });
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Current count");
  await stack.restart("spec");
  await openSpec(page, stack);
  expect((await stack.snapshot()).source_revision_hash).toBe(saved.source_revision_hash);
  await expect(component.locator(".spec-port-row")).toContainText("count");
});

test("@smoke preserves an invalid draft, cancels it, and saves a corrected draft", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const before = await stack.snapshot();
  const source = stack.archive(stack.path());
  let draft = await portDraft(component);
  await draft.getByLabel("Port ID").fill("count");
  await draft.getByLabel("Range").fill("31::0");
  await draft.getByRole("button", { name: "Save to Spec" }).click();
  await expect(draft.getByRole("alert")).toContainText("left:right expression pair");
  await expect(draft.getByLabel("Range")).toHaveValue("31::0");
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  await draft.getByRole("button", { name: "Cancel" }).click();
  await expect(component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / })).toBeFocused();
  expect(stack.archive(stack.path())).toEqual(source);
  draft = await portDraft(component);
  await draft.getByLabel("Port ID").fill("count");
  await draft.getByLabel("Range").fill("7:0");
  await draft.getByRole("button", { name: "Save to Spec" }).click();
  await openSpec(page, stack);
  expect((await stack.snapshot()).components[0].ports[0]).toMatchObject({ name: "count", range: "7:0", width: "[7:0]" });
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("count");
});

for (const family of ["wire", "transactional", "structured"]) {
  test(`preserves saved ${family} ports with the release editing policy`, async ({ page, stack }) => {
    await newSpec(page, stack);
    const component = await addComponent(page, stack);
    const initial = await stack.snapshot();
    const port = family === "transactional"
      ? { name: "interface0", family, initiative: "provides", kind: "custom", custom_kind: "service0", bus_width: "DATA_WIDTH", description: "Interface contract" }
      : { name: "interface0", family, direction: "out", description: "Interface contract", ...(family === "wire" ? { range: "WIDTH-1:0" } : {}) };
    await stack.commit([...(family === "wire" ? [{ type: "update_parameter", component: initial.components[0].ref, parameter: { name: "WIDTH", rtl_type: "int unsigned", value: "8" } }] : []), { type: "add_component_port", component: initial.components[0].ref, port }]);
    await openSpec(page, stack);
    const row = component.locator(".spec-port-row", { hasText: "interface0" });
    await expect(row).toContainText("Interface contract");
    if (family === "wire") {
      await row.getByRole("button", { name: /^Options for port/ }).click();
      await page.getByRole("menu").getByRole("menuitem", { name: "Edit", exact: true }).click();
      const draft = component.locator(".spec-port-editor");
      await expect(draft.getByLabel("Port ID")).toHaveCount(0);
      await draft.getByLabel("Description").fill("Updated interface contract");
      await draft.getByRole("button", { name: "Save to Spec" }).click();
    } else {
      await expect(row.getByRole("button", { name: "Edit", exact: true })).toHaveCount(0);
      await expect(row).toContainText("Read-only");
      const { name, ...update } = port;
      await stack.commit([{ type: "update_component_port", component: initial.components[0].ref, name, port: { ...update, description: "Updated interface contract" } }]);
    }
    await openSpec(page, stack);
    expect((await stack.snapshot()).components[0].ports[0]).toMatchObject({ name: "interface0", style: family, description: "Updated interface contract" });
    expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Updated interface contract");
  });
}

test("failed opens and an existing destination preserve the active Spec", async ({ page, stack }) => {
  await newSpec(page, stack);
  await addComponent(page, stack);
  const source = stack.archive(stack.path());
  writeFileSync(stack.path("malformed.spec"), "not an archive");
  for (const path of [stack.path("missing.spec"), stack.path("malformed.spec")]) {
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: /Open Spec/ }).click();
    await page.getByText("More options", { exact: true }).click();
    await page.getByLabel("File path", { exact: true }).fill(path);
    await page.getByRole("button", { name: "Open Spec", exact: true }).click();
    await expect(page.getByRole("alert").first()).toBeVisible();
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Coverage authoring", exact: true })).toBeVisible();
  }
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /New Spec/ }).click();
  await page.getByLabel("Spec name").fill("Replacement");
  await page.getByText("More options", { exact: true }).click();
  await page.getByLabel("File path", { exact: true }).fill(stack.path());
  await page.getByRole("button", { name: "Create Spec", exact: true }).click();
  await expect(page.getByRole("alert").first()).toBeVisible();
  expect(stack.archive(stack.path())).toEqual(source);
});

test("linked views preserve a stale draft until an explicit reviewed retry", async ({ page, context, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  await editText(component, "Private draft from first writer");
  const second = await context.newPage();
  const selected = await page.evaluate(() => JSON.parse(sessionStorage.getItem("spec2gds.spec.selection")!));
  await second.goto(`${stack.spec}/editor?owner_document_key=${encodeURIComponent(selected.key)}&edit_context_id=${encodeURIComponent(selected.access.context_id)}`);
  await expect(second.locator(".spec-paper")).toBeVisible();
  const other = second.locator(`#${await component.getAttribute("id")}`);
  await editText(other, "Saved by second writer");
  await other.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(other).toContainText("Saved by second writer");
  const saved = await stack.snapshot();
  await expect(component.getByLabel("Component explanation")).toHaveValue("Private draft from first writer");
  await component.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(component.getByRole("alert")).toContainText("preserved draft");
  expect((await stack.snapshot()).source_revision_hash).toBe(saved.source_revision_hash);
  await page.getByRole("button", { name: "Use reviewed revision for next save" }).click();
  await component.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(component).toContainText("Private draft from first writer");
  await openSpec(page, stack);
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Private draft from first writer");
});

test("names retain identity and keyboard editing works at a narrow width", async ({ page, stack }) => {
  await page.setViewportSize({ width: 560, height: 760 });
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const before = await stack.snapshot();
  await editText(component, "Keyboard-authored description");
  const save = component.getByRole("button", { name: "Save to Spec", exact: true });
  await save.focus(); await page.keyboard.press("Enter");
  await expect(component).toContainText("Keyboard-authored description");
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Rename", exact: true }).click();
  await component.getByLabel("Name", { exact: true }).fill("Counter display name");
  await save.focus(); await page.keyboard.press("Enter");
  await expect(component.getByRole("heading", { name: "Counter display name", exact: true })).toBeVisible();
  await openSpec(page, stack);
  const saved = await stack.snapshot();
  expect(saved.document_id).toBe(before.document_id);
  expect(saved.components[0].ref).toEqual(before.components[0].ref);
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Counter display name");
});

test("creates an entry Design and Component instance through the UI and reopens it", async ({ page, stack }) => {
  await newSpec(page, stack);
  await addComponent(page, stack);
  const before = await stack.snapshot();
  const designs = page.locator("#designs");
  await designs.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add design…", exact: true }).click();
  await page.getByLabel("Design name").fill("top");
  await page.getByRole("button", { name: "Create design", exact: true }).click();
  await expect.poll(async () => (await stack.snapshot()).designs.length).toBe(1);
  const saved = await stack.snapshot();
  expect(saved.entry_designs).toHaveLength(1);
  const design = page.locator(`#design-${saved.designs[0].ref.entity_id.replaceAll("_", "-")}`);
  await design.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add component instance…", exact: true }).click();
  await design.getByLabel("Instance ID").fill("counter0");
  await design.getByLabel("Component", { exact: true }).selectOption(before.components[0].vlnv);
  await design.getByRole("button", { name: "Add instance", exact: true }).click();
  await expect(design).toContainText("counter0");
  await openSpec(page, stack);
  const reopened = await stack.snapshot();
  expect(reopened.designs[0].instances[0]).toMatchObject({ name: "counter0", component_vlnv: before.components[0].vlnv });
  expect(reopened.components[0].ref).toEqual(before.components[0].ref);
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("counter0");
});

test("SystemVerilog add, edit, delete and reopen use real source", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menuitem", { name: "Add SystemVerilog section…" }).click();
  await component.locator(".cm-content").fill("logic saved_marker;\n");
  await component.getByRole("button", { name: "Add section", exact: true }).click();
  await expect(component.locator(".cm-content")).toHaveCount(0);
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("saved_marker");
  await openSpec(page, stack);
  await component.getByRole("button", { name: "Options for SystemVerilog", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit", exact: true }).click();
  await component.locator(".cm-content").fill("logic edited_marker;\n");
  await component.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(component.locator(".cm-content")).toHaveCount(0);
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("edited_marker");
  page.once("dialog", dialog => dialog.accept());
  await component.getByRole("button", { name: "Options for SystemVerilog", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Delete", exact: true }).click();
  await openSpec(page, stack);
  expect((await stack.snapshot()).entity_sections).toEqual([]);
  expect(Object.values(stack.archive(stack.path())).join("\n")).not.toContain("edited_marker");
});

test("editing visible text preserves hidden bus interfaces and other source members", async ({ page, stack }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const source = stack.archive(stack.path());
  const component = page.locator("#component-component-leaf");
  await editText(component, "Updated explanation with hidden source retained");
  await component.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(component).toContainText("Updated explanation with hidden source retained");
  const saved = stack.archive(stack.path());
  for (const [name, content] of Object.entries(source)) {
    if (name.endsWith(".xml") && !name.includes("demo-leaf-")) expect(saved[name]).toBe(content);
    if (!name.endsWith(".xml") && name !== "manifest.json") expect(saved[name]).toBe(content);
    if (name.includes("demo-leaf-") && name.endsWith(".xml")) {
      const hidden = content.match(/<ipxact:busInterfaces>[\s\S]*?<\/ipxact:busInterfaces>/)?.[0];
      expect(hidden).toBeTruthy(); expect(saved[name]).toContain(hidden);
    }
  }
  await openSpec(page, stack);
  expect(stack.archive(stack.path())).toEqual(saved);
});

test("renders and downloads a source-derived SVG without a Circuit service", async ({ page, stack }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const before = await stack.snapshot();
  const card = page.locator(".spec-topology-card").filter({ has: page.getByRole("img") }).first();
  await expect(card.getByRole("img")).toBeVisible();
  await card.getByRole("button", { name: "Options for circuit preview", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Expand", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Circuit topology", exact: true })).toBeVisible();
  await page.keyboard.press("Escape");
  const event = page.waitForEvent("download");
  await card.getByRole("button", { name: "Options for circuit preview", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Download SVG" }).click();
  const path = await (await event).path();
  expect(readFileSync(path!, "utf8")).toContain("<svg");
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
});

test("a delayed response cannot replace a newly selected Spec", async ({ page, stack }) => {
  await newSpec(page, stack);
  await addComponent(page, stack);
  const first = await stack.snapshot();
  const other = stack.path("second.spec");
  await stack.json("/documents/create", { path: other, document_id: "second", title: "Second source" });
  let release!: () => void, arrived!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  const requested = new Promise<void>(resolve => { arrived = resolve; });
  let delayed = false;
  await page.route("**/documents/view?*", async route => {
    if (!delayed && route.request().url().includes(encodeURIComponent(first.owner_document_key))) {
      delayed = true;
      const response = await route.fetch();
      arrived(); await held;
      await route.fulfill({ response });
    } else await route.continue();
  });
  try {
    await stack.commit([{ type: "create_entity", kind: "component", name: "older_response" }], first);
    await expect.poll(() => delayed).toBe(true);
    await requested;
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: /Open Spec/ }).click();
    await page.getByText("More options", { exact: true }).click();
    await page.getByLabel("File path", { exact: true }).fill(other);
    await page.getByRole("button", { name: "Open Spec", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Second source", exact: true })).toBeVisible();
    const response = page.waitForResponse(response => response.url().includes("/documents/view?") && response.url().includes(encodeURIComponent(first.owner_document_key)));
    release();
    await (await response).finished();
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
    await page.unroute("**/documents/view?*");
    await expect(page.getByRole("heading", { name: "Second source", exact: true })).toBeVisible();
    await expect(page.locator(".spec-port-row")).toHaveCount(0);
    await expect(page.getByRole("heading", { name: "older_response", exact: true })).toHaveCount(0);
  } finally { release(); }
});

test("source events reconnect after restart and show current saved source", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const ref = (await stack.snapshot()).components[0].ref;
  await stack.restart("spec");
  await stack.json("/documents/open", { path: stack.path() });
  await stack.commit([{ type: "set_entity_metadata", entity: ref, description: "Saved after service restart" }]);
  await expect(component).toContainText("Saved after service restart", { timeout: 30_000 });
  await expect(page.getByText("Up to date", { exact: true })).toBeVisible();
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Saved after service restart");
});

test("an Activity retains its enqueued source after source editing and service restart", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const baseline = await stack.snapshot();
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Controlled barrier", exact: true }).click();
  await expect.poll(() => existsSync(`${stack.directory}/barrier/started`)).toBe(true);
  await stack.commit([{ type: "set_entity_metadata", entity: baseline.components[0].ref, description: "Later source description" }]);
  const current = await stack.snapshot();
  expect(current.source_revision_hash).not.toBe(baseline.source_revision_hash);
  await stack.restart("spec");
  await stack.json("/documents/open", { path: stack.path() });
  const reopened = await stack.snapshot();
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Later source description");
  writeFileSync(`${stack.directory}/barrier/release`, "continue");
  await expect.poll(async () => (await stack.json("/executions")).executions.at(-1)?.status).toBe("succeeded");
  const execution = (await stack.json("/executions")).executions.at(-1);
  expect(execution.source_revision_hash).toBe(baseline.source_revision_hash);
  expect(execution.report.source_revision).toBe(baseline.source_revision_hash);
  expect((await stack.snapshot()).source_revision_hash).toBe(reopened.source_revision_hash);
});

for (const [title, status] of [["Source proof", "succeeded"], ["Controlled failure", "failed"], ["Controlled barrier", "cancelled"]]) {
  test(`Activity ${title} reaches its real ${status} state`, async ({ page, stack }) => {
    await newSpec(page, stack);
    const component = await addComponent(page, stack);
    const before = await stack.snapshot();
    await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
    await page.getByRole("menu").getByRole("menuitem", { name: title, exact: true }).click();
    if (status === "cancelled") {
      await expect.poll(() => existsSync(`${stack.directory}/barrier/started`)).toBe(true);
      if (await page.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await page.locator("#editor-activity-trigger").click();
      const job = page.locator(".activity-item").filter({ hasText: title });
      const options = job.getByRole("button", { name: "Options", exact: true });
      const cancel = job.getByRole("menuitem", { name: "Cancel", exact: true });
      await options.click(); await expect(cancel).toBeEnabled(); await page.keyboard.press("Escape");
      await page.locator(".utility-heading").getByRole("button", { name: "Options", exact: true }).click();
      await page.getByRole("menuitem", { name: "Refresh", exact: true }).click();
      await options.click(); await expect(cancel).toBeEnabled(); await page.keyboard.press("Escape");
      await page.reload();
      await openSpec(page, stack);
      if (await page.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await page.locator("#editor-activity-trigger").click();
      await options.click(); await expect(cancel).toBeEnabled(); await cancel.click();
    }
    await expect.poll(async () => (await stack.json("/executions")).executions.at(-1)?.status).toBe(status);
    if (!await page.getByRole("heading", { name: "Activity", exact: true }).isVisible()) {
      if (await page.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await page.locator("#editor-activity-trigger").click();
    }
    await expect(page.locator(".activity-item").filter({ hasText: title }).first()).toContainText(status);
    const execution = (await stack.json("/executions")).executions.at(-1);
    expect(execution.source_revision_hash).toBe(before.source_revision_hash);
    if (status === "succeeded") {
      expect(execution.artifact_ids.length).toBe(1);
      const artifact = await fetch(`${stack.spec}/artifacts/${execution.artifact_ids.at(-1)}/content?owner_document_key=${encodeURIComponent(before.owner_document_key)}`);
      expect(artifact.ok).toBe(true);
      expect(await artifact.text()).toBe(before.source_revision_hash);
    }
    await stack.restart("spec");
    await openSpec(page, stack);
    expect((await stack.json("/executions")).executions.at(-1).status).toBe(status);
    expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  });
}

test("exports target Section details as a downloadable saved JSON artifact", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const initial = await stack.snapshot();
  const target = initial.components[0].ref;
  await stack.commit([{
    type: "set_entity_metadata", entity: target, description: "Saved diagnostic explanation",
  }]);
  await openSpec(page, stack);
  const before = await stack.snapshot();
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Export target details (JSON)", exact: true }).click();
  await expect.poll(async () => (await stack.json("/executions")).executions.at(-1)?.status).toBe("succeeded");
  if (await page.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await page.locator("#editor-activity-trigger").click();
  await expect(page.getByRole("link", { name: "Download JSON" })).toBeVisible();
  const event = page.waitForEvent("download");
  await page.getByRole("link", { name: "Download JSON" }).click();
  const download = await event;
  expect(download.suggestedFilename()).toMatch(/-section-details\.json$/);
  const value = JSON.parse(readFileSync((await download.path())!, "utf8"));
  expect(value).toMatchObject({ schema_version: "spec2gds.section-diagnostics.v1", target, source_revision_hash: before.source_revision_hash });
  expect(JSON.stringify(value.sections)).toContain("Saved diagnostic explanation");
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  await stack.restart("spec");
  await openSpec(page, stack);
  if (await page.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await page.locator("#editor-activity-trigger").click();
  if (await page.locator("#editor-activity-trigger").getAttribute("aria-expanded") !== "true") await page.locator("#editor-activity-trigger").click();
  await expect(page.getByRole("link", { name: "Download JSON" })).toBeVisible();
});

test("downloads a generated RTL project", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const target = (await stack.snapshot()).components[0].ref;
  await stack.commit([
    { type: "add_component_port", component: target, port: { name: "a", family: "wire", direction: "in" } },
    { type: "add_component_port", component: target, port: { name: "y", family: "wire", direction: "out" } },
    { type: "upsert_entity_section", parent: target, section_type: "sv", payload: { content: "assign y = a;" } },
  ]);
  await openSpec(page, stack);
  const before = await stack.snapshot();
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menuitem", { name: "Generate RTL", exact: true }).click();
  await page.locator("#editor-activity-trigger").click();
  const job = page.locator(".activity-item").filter({ has: page.getByText("Generate RTL", { exact: true }) });
  const link = job.getByRole("link", { name: "Download RTL project", exact: true });
  await expect(link).toBeVisible();
  const event = page.waitForEvent("download");
  await link.click();
  const download = await event;
  expect(download.suggestedFilename()).toBe("rtl-project.zip");
  const path = stack.path(download.suggestedFilename());
  await download.saveAs(path);
  const files = stack.archive(path);
  const manifest = JSON.parse(files["generation-manifest.json"]);
  expect(manifest).toMatchObject({ target, source_revision_hash: before.source_revision_hash });
  expect(Object.keys(files).sort()).toEqual([
    "generation-manifest.json", ...manifest.files.map((file: { path: string }) => file.path),
  ].sort());
  expect(Object.keys(files)).toEqual(expect.arrayContaining(["Makefile", "README.md", "rtl/files.f", "sim/smoke_tb.sv"]));
  expect(Object.entries(files).filter(([name]) => name.startsWith("rtl/") && name.endsWith(".sv"))
    .some(([, content]) => content.includes("assign y = a;"))).toBe(true);
  await expect(page.getByRole("link", { name: "Download report", exact: true })).toBeVisible();
});

test("catalog: browse, import, rename a copy, reopen, and generate RTL without prior Verify", async ({ page, stack }) => {
  await stack.start("catalog");
  await newSpec(page, stack);
  const browse = async () => {
    await page.locator("#components").locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
    await page.getByRole("menuitem", { name: "Import from catalog…", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Component library", exact: true });
    await dialog.getByLabel("Search Components").fill("shift_comb");
    await dialog.locator(".spec-catalog-result", { hasText: "Shift" }).first().click();
    await expect(dialog.getByRole("heading", { name: "Shift", exact: true })).toBeVisible();
    return dialog;
  };
  let dialog = await browse();
  await expect(dialog.getByRole("button", { name: "Import into Spec", exact: true })).toBeEnabled();
  await dialog.screenshot({ path: test.info().outputPath("component-library.png") });
  await dialog.getByRole("button", { name: "Import into Spec", exact: true }).click();
  await expect(dialog).not.toBeVisible();
  const first = await stack.snapshot();
  expect(first.components).toHaveLength(1);
  expect(first.catalog_origins).toHaveLength(1);
  expect(first.catalog_origins[0].functional_component_id).toBe("shift");
  expect(first.catalog_origins[0].implementation_id).toBe("shift_comb");
  expect(first.catalog_origins[0].selected_via_default).toBe(true);
  const component = page.locator(`#component-${first.components[0].ref.entity_id.replaceAll("_", "-")}`);
  await expect(component.locator(".spec-sv-source")).toContainText("always_comb");
  expect(first.components[0].parameters.find((p: any) => p.name === "W").value).toBe("32");
  const parameters = component.locator(".spec-hardware-controls > details").filter({ has: page.getByText("Parameters", { exact: true }) });
  await parameters.locator("summary").click();
  await parameters.getByRole("button", { name: "Options for parameter W", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit", exact: true }).click();
  await parameters.getByLabel("Default expression", { exact: true }).fill("16");
  await parameters.getByRole("button", { name: "Save parameter to Spec", exact: true }).click();
  await expect.poll(async () => (await stack.snapshot()).components[0].parameters.find((p: any) => p.name === "W").value).toBe("16");
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true })).toBeEnabled();
  await page.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true }).click();
  await page.locator("#editor-activity-trigger").click();
  await expect(page.getByRole("heading", { name: "Activity", exact: true })).toBeVisible();
  await expect.poll(async () => (await stack.json("/documents/view")).activity.executions.some((e: any) => e.status === "succeeded")).toBe(true);
  expect((await stack.snapshot()).verifications[0].status).toBe("passed");
  if (await page.getByRole("button", { name: "Close side panel", exact: true }).isVisible()) await page.getByRole("button", { name: "Close side panel", exact: true }).click();
  dialog = await browse();
  await dialog.getByRole("button", { name: "Import into Spec", exact: true }).click();
  await expect(dialog.getByRole("heading", { name: "Import preview", exact: true })).toBeVisible();
  await dialog.getByLabel("Import as a renamed copy").check();
  await expect(dialog.getByLabel(/Local name for/).first()).toBeVisible();
  await dialog.getByLabel(/Local name for/).first().fill("Local barrel shifter");
  await dialog.getByRole("button", { name: "Import into Spec", exact: true }).click();
  await expect.poll(async () => (await stack.snapshot()).components.length).toBe(2);
  await openSpec(page, stack);
  const reopened = await stack.snapshot();
  expect(reopened.components).toHaveLength(2);
  expect(reopened.components.some((c: any) => c.display_name === "Local barrel shifter")).toBe(true);
  expect(reopened.catalog_origins).toHaveLength(2);
  await stack.start("circuit"); await stack.start("circuit-ui");
  await page.locator("#designs").locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menuitem", { name: "Add design…", exact: true }).click();
  await page.getByLabel("Design name", { exact: true }).fill("Catalog integration");
  await page.getByRole("button", { name: "Create design", exact: true }).click();
  const importedDesign = (await stack.snapshot()).designs[0];
  const design = page.locator(`#design-${importedDesign.ref.entity_id.replaceAll("_", "-")}`);
  await design.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add component instance…", exact: true }).click();
  await design.getByLabel("Instance ID", { exact: true }).fill("u_barrel");
  await design.getByLabel("Component", { exact: true }).selectOption(first.components[0].vlnv);
  await design.getByRole("button", { name: "Add instance", exact: true }).click();
  expect((await stack.snapshot()).designs[0].instances[0].component_vlnv).toBe(first.components[0].vlnv);
  const opened = page.waitForEvent("popup");
  await design.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Open in Circuit Designer", exact: true }).click();
  const circuit = await opened;
  await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
  await expect(circuit.locator(".react-flow__node")).toHaveCount(1);
  await circuit.close();
  await design.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true }).click();
  await expect.poll(async () => (await stack.json("/executions")).executions.filter((e: any) => e.target?.entity_id === importedDesign.ref.entity_id).at(-1)?.status).toBe("succeeded");
  if (await page.getByRole("button", { name: "Close side panel", exact: true }).isVisible()) await page.getByRole("button", { name: "Close side panel", exact: true }).click();
  for (const theme of ["clean", "obsidian"]) {
    if (await page.locator("html").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /Switch theme/ }).click();
    await page.setViewportSize({ width: 560, height: 760 });
    await component.scrollIntoViewIfNeeded();
    await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
    const menu = page.getByRole("menu", { name: "Options for shift_comb", exact: true });
    await expect(menu).toBeVisible();
    expect(await menu.evaluate(e => e.scrollWidth <= e.clientWidth)).toBe(true);
    const bounds = await menu.boundingBox();
    expect(bounds).not.toBeNull();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(560);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(760);
    await page.screenshot({ path: test.info().outputPath(`catalog-options-${theme}.png`) });
    await page.keyboard.press("Escape");
    await expect(component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / })).toBeFocused();
  }
});

test("catalog: import default Multiply, swap one instance to Shift-and-add, check Circuit, RTL, and offline reopen", async ({ page, stack }) => {
  await stack.start("catalog");
  await newSpec(page, stack);
  await page.locator("#components").locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menuitem", { name: "Import from catalog…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Component library", exact: true });
  await dialog.getByLabel("Search Components").fill("multiply_operator");
  await dialog.locator(".spec-catalog-result", { hasText: "Multiply" }).first().click();
  await expect(dialog.getByRole("heading", { name: "Multiply", exact: true })).toBeVisible();
  await dialog.getByRole("button", { name: "Import into Spec", exact: true }).click();
  await expect(dialog).not.toBeVisible();

  const afterImport = await stack.snapshot();
  const specPath = afterImport.source_path;
  const opComp = afterImport.components[0];
  expect(afterImport.catalog_origins[0]).toMatchObject({
    functional_component_id: "multiply",
    contract_version: "1.0.0",
    implementation_id: "multiply_operator",
    selected_via_default: true,
  });

  const designId = "design_mult_top";
  await stack.commit([
    { type: "create_entity", kind: "design", name: "Multiply Top", entity_id: designId, entry_design: true },
    {
      type: "set_design_interface",
      design: `design:${designId}`,
      ports: [
        { name: "a0", direction: "in", range: "3:0" },
        { name: "b0", direction: "in", range: "3:0" },
        { name: "p0", direction: "out", range: "7:0" },
        { name: "a1", direction: "in", range: "7:0" },
        { name: "b1", direction: "in", range: "7:0" },
        { name: "p1", direction: "out", range: "15:0" },
      ],
      parameters: [],
    },
    { type: "upsert_instance", design: `design:${designId}`, instance: { name: "u0", component_vlnv: opComp.vlnv, parameter_values: { W: "4", SIGNED: "1" } } },
    { type: "upsert_instance", design: `design:${designId}`, instance: { name: "u1", component_vlnv: opComp.vlnv, parameter_values: { W: "8", SIGNED: "0" } } },
    { type: "upsert_connection", design: `design:${designId}`, connection: { name: "n_a0", kind: "ad_hoc", port_endpoints: [{ instance_name: "u0", port_name: "a_i" }], external_ports: [{ port_name: "a0" }] } },
    { type: "upsert_connection", design: `design:${designId}`, connection: { name: "n_b0", kind: "ad_hoc", port_endpoints: [{ instance_name: "u0", port_name: "b_i" }], external_ports: [{ port_name: "b0" }] } },
    { type: "upsert_connection", design: `design:${designId}`, connection: { name: "n_p0", kind: "ad_hoc", port_endpoints: [{ instance_name: "u0", port_name: "product_o" }], external_ports: [{ port_name: "p0" }] } },
    { type: "upsert_connection", design: `design:${designId}`, connection: { name: "n_a1", kind: "ad_hoc", port_endpoints: [{ instance_name: "u1", port_name: "a_i" }], external_ports: [{ port_name: "a1" }] } },
    { type: "upsert_connection", design: `design:${designId}`, connection: { name: "n_b1", kind: "ad_hoc", port_endpoints: [{ instance_name: "u1", port_name: "b_i" }], external_ports: [{ port_name: "b1" }] } },
    { type: "upsert_connection", design: `design:${designId}`, connection: { name: "n_p1", kind: "ad_hoc", port_endpoints: [{ instance_name: "u1", port_name: "product_o" }], external_ports: [{ port_name: "p1" }] } },
  ]);

  await page.reload();
  const designSection = page.locator(`#design-${designId.replaceAll("_", "-")}`);
  await expect(designSection).toBeVisible();

  // Switch u0 to Shift-and-add while keeping u1 on SystemVerilog operator
  await designSection.getByRole("button", { name: "Options for instance u0", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Change uArch implementation…", exact: true }).click();
  const swapDialog = page.getByRole("dialog", { name: "Change uArch implementation", exact: true });
  await expect(swapDialog).toBeVisible();
  await swapDialog.getByRole("radio", { name: /Shift-and-add/ }).check();
  await swapDialog.getByRole("button", { name: "Review swap", exact: true }).click();
  await expect(swapDialog.getByRole("region", { name: "Replacement preview", exact: true })).toContainText("Preserved connections: 3");
  await swapDialog.getByRole("button", { name: "Apply uArch swap", exact: true }).click();
  await expect(swapDialog).not.toBeVisible();

  const afterSwap = await stack.snapshot();
  const swappedDesign = afterSwap.designs.find((d: any) => d.ref.entity_id === designId);
  expect(swappedDesign.instances.map((i: any) => i.name)).toEqual(["u0", "u1"]);
  expect(swappedDesign.instances[0].component_vlnv).toContain("multiply_shift_add");
  expect(Object.fromEntries(swappedDesign.instances[0].parameter_values)).toEqual({ W: "4", SIGNED: "1" });
  expect(swappedDesign.instances[1].component_vlnv).toContain("multiply_operator");
  expect(Object.fromEntries(swappedDesign.instances[1].parameter_values)).toEqual({ W: "8", SIGNED: "0" });
  expect(swappedDesign.connections).toHaveLength(6);

  // Verify Circuit Designer projection shows both instances cleanly
  await stack.start("circuit");
  await stack.start("circuit-ui");
  const popupPromise = page.waitForEvent("popup");
  await designSection.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Open in Circuit Designer", exact: true }).click();
  const circuit = await popupPromise;
  await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
  // 2 instances (u0, u1) + 6 external boundary port nodes = 8 nodes, 6 edges
  await expect(circuit.locator(".react-flow__node")).toHaveCount(8);
  await expect(circuit.locator(".react-flow__edge")).toHaveCount(6);
  await expect(circuit.locator(".react-flow__node", { hasText: "u0" })).toBeVisible();
  await expect(circuit.locator(".react-flow__node", { hasText: "u1" })).toBeVisible();
  await circuit.close();

  // Verify RTL generation for the design passes cleanly
  await designSection.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true }).click();
  await expect.poll(async () => (await stack.json("/executions")).executions.filter((e: any) => e.target?.entity_id === designId).at(-1)?.status).toBe("succeeded");

  // Reopen saved Spec while Catalog service is stopped offline
  await stack.stop("catalog");
  await openSpec(page, stack, specPath);
  const offlineReopen = await stack.snapshot();
  const offlineDesign = offlineReopen.designs.find((d: any) => d.ref.entity_id === designId);
  expect(offlineDesign.instances[0].component_vlnv).toContain("multiply_shift_add");
  expect(offlineDesign.instances[1].component_vlnv).toContain("multiply_operator");
});

test("@smoke hosted designers keep independent tabs and saved files", async ({ page, browser, stack }) => {
  const { mkdirSync } = await import("node:fs");
  mkdirSync(stack.path("alice")); mkdirSync(stack.path("bob"));
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  const createAt = async (target: Page, path: string) => {
    await target.goto(`${stack.spec}/editor`);
    await target.getByRole("menuitem", { name: "File", exact: true }).click();
    await target.getByRole("menuitem", { name: /New Spec/ }).click();
    await target.getByLabel("Spec name", { exact: true }).fill("Counter");
    await target.getByText("More options", { exact: true }).click();
    await target.getByLabel("File path", { exact: true }).fill(path);
    await target.getByRole("button", { name: "Create Spec", exact: true }).click();
    await expect(target.getByRole("heading", { name: "Counter", exact: true })).toBeVisible();
  };
  try {
    await Promise.all([createAt(page, stack.path("alice/work.spec")), createAt(other, stack.path("bob/work.spec"))]);
    const before = readFileSync(stack.path("alice/work.spec"));
    await other.locator(".spec-cover").getByRole("button", { name: "Options for Spec", exact: true }).click();
    await other.getByRole("menu").getByRole("menuitem", { name: "Edit name", exact: true }).click();
    await other.getByLabel("Spec name", { exact: true }).fill("Bob counter");
    await other.getByRole("button", { name: "Save to Spec", exact: true }).click();
    await expect(other.getByRole("heading", { name: "Bob counter", exact: true })).toBeVisible();
    await expect(page.getByRole("heading", { name: "Counter", exact: true })).toBeVisible();
    expect(readFileSync(stack.path("alice/work.spec"))).toEqual(before);
    const oldParticipant = await page.evaluate(() => JSON.parse(sessionStorage.getItem("spec2gds.spec.selection")!).access.participant_id);
    await page.reload();
    await expect(page.getByRole("heading", { name: "Counter", exact: true })).toBeVisible();
    await expect(page.getByText("This Spec is read-only.", { exact: false })).toHaveCount(0);
    const newParticipant = await page.evaluate(() => JSON.parse(sessionStorage.getItem("spec2gds.spec.selection")!).access.participant_id);
    expect(newParticipant).not.toBe(oldParticipant);
  } finally { await otherContext.close(); }
});

test("a duplicated tab opens read-only and Create Copy starts independent editing", async ({ page, stack }) => {
  await newSpec(page, stack);
  const before = readFileSync(stack.path());
  const popupPromise = page.waitForEvent("popup");
  await page.evaluate(() => { window.open(window.location.href, "_blank"); });
  const duplicate = await popupPromise;
  await expect(duplicate.getByText("This Spec is read-only.", { exact: false })).toBeVisible();
  await duplicate.getByRole("button", { name: "Create Copy…", exact: true }).click();
  await duplicate.getByLabel("Spec name", { exact: true }).fill("Separate copy");
  await duplicate.getByRole("button", { name: "Create Copy", exact: true }).click();
  await expect(duplicate.getByRole("heading", { name: "Separate copy", exact: true })).toBeVisible();
  await expect(duplicate.getByText("This Spec is read-only.", { exact: false })).toHaveCount(0);
  expect(readFileSync(stack.path())).toEqual(before);
  expect(existsSync(stack.path("separate-copy.spec"))).toBe(true);
  await duplicate.close();
});

test("the hosted picker stops at Spec root and rejects a typed escape", async ({ page, stack }) => {
  await page.goto(`${stack.spec}/editor`);
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /New Spec/ }).click();
  await page.getByLabel("Spec name", { exact: true }).fill("Bounded design");
  await page.getByRole("button", { name: "Change location", exact: true }).click();
  await expect(page.getByRole("button", { name: "Spec root", exact: true })).toBeDisabled();
  await expect(page.getByRole("navigation", { name: "Folder location" })).toHaveText("Spec root");
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByText("More options", { exact: true }).click();
  await page.getByLabel("File path", { exact: true }).fill(`${stack.directory}/../escape.spec`);
  await page.getByRole("button", { name: "Create Spec", exact: true }).click();
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Spec root");
  expect(existsSync(`${stack.directory}/../escape.spec`)).toBe(false);
});


test("name-only creation, folder selection, Open, and Copy agree with saved archives", async ({ page, stack }) => {
  await newSpec(page, stack);
  expect(existsSync(stack.path())).toBe(true);
  expect((await stack.snapshot()).narrative.title).toBe("Coverage authoring");
  const original = readFileSync(stack.path());
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Create Copy/ }).click();
  await expect(page.getByLabel("Spec name", { exact: true })).toHaveValue("Coverage authoring copy");
  await page.getByRole("button", { name: "Change location" }).click();
  await page.getByRole("button", { name: /New folder/ }).click();
  await page.getByLabel("New folder name").fill("Copies");
  await page.getByRole("button", { name: "Add folder", exact: true }).click();
  await expect(page.getByRole("button", { name: "Copies", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Use this folder" }).click();
  await page.getByRole("button", { name: "Create Copy", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Coverage authoring copy", exact: true })).toBeVisible();
  const copiedPath = stack.path("Copies/coverage-authoring-copy.spec");
  expect(existsSync(copiedPath)).toBe(true);
  expect(readFileSync(stack.path())).toEqual(original);
  expect(Object.values(stack.archive(copiedPath)).join("\n")).toContain("Coverage authoring copy");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /Open Spec/ }).click();
  await expect(page.getByRole("button", { name: "Spec root", exact: true })).toBeDisabled();
  await page.getByLabel("Filter folders and Specs").fill("COVERAGE-AUTHORING.SPEC");
  await page.getByRole("button", { name: /^coverage-authoring\.spec$/ }).click();
  await page.getByRole("button", { name: "Open Spec", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Coverage authoring", exact: true })).toBeVisible();
  expect(readFileSync(stack.path())).toEqual(original);
});

test("duplicate names keep the form and saved Spec intact", async ({ page, stack }) => {
  await newSpec(page, stack);
  const before = readFileSync(stack.path());
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: /New Spec/ }).click();
  await page.getByLabel("Spec name", { exact: true }).fill("Coverage authoring");
  await page.getByText("More options", { exact: true }).click();
  await page.getByLabel("File path", { exact: true }).fill(stack.path("different-filename.spec"));
  await page.getByRole("button", { name: "Create Spec", exact: true }).click();
  await expect(page.getByRole("alert")).toContainText("already exists");
  await expect(page.getByLabel("Spec name", { exact: true })).toHaveValue("Coverage authoring");
  await expect(page.getByLabel("File path", { exact: true })).toHaveValue(stack.path("different-filename.spec"));
  expect(existsSync(stack.path("different-filename.spec"))).toBe(false);
  expect(readFileSync(stack.path())).toEqual(before);
});

test("explicit port ranges preserve invalid drafts and preview containers span the available width", async ({ page, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const before = await stack.snapshot();
  const archive = stack.archive(stack.path());
  let draft = await portDraft(component);
  await draft.getByLabel("Port ID", { exact: true }).fill("bus");
  await draft.getByLabel("Description", { exact: true }).fill("Retained description");
  await draft.getByLabel("Range", { exact: true }).fill("15-0");
  await draft.getByRole("button", { name: "Save and add another", exact: true }).click();
  await expect(draft.getByLabel("Range", { exact: true })).toBeFocused();
  await expect(draft.getByLabel("Range", { exact: true })).toHaveAttribute("aria-invalid", "true");
  await expect(draft.getByRole("alert")).toContainText("Use left:right");
  await expect(draft.getByLabel("Description", { exact: true })).toHaveValue("Retained description");
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  expect(stack.archive(stack.path())).toEqual(archive);
  await draft.getByLabel("Range", { exact: true }).fill("[15:0]");
  await draft.getByRole("button", { name: "Save to Spec", exact: true }).click();
  let row = component.locator(".spec-port-row").filter({ has: page.getByRole("rowheader", { name: "bus", exact: true }) });
  await row.getByRole("button", { name: "Options for port bus", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit", exact: true }).click();
  draft = component.locator(".spec-port-editor");
  await expect(draft.getByLabel("Range", { exact: true })).toHaveValue("15:0");
  const saved = await stack.snapshot();
  await draft.getByLabel("Range", { exact: true }).fill("15-0");
  await draft.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(draft.getByLabel("Range", { exact: true })).toBeFocused();
  expect((await stack.snapshot()).source_revision_hash).toBe(saved.source_revision_hash);
  await draft.getByLabel("Range", { exact: true }).fill("15:15");
  await draft.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await openSpec(page, stack);
  row = component.locator(".spec-port-row").filter({ has: page.getByRole("rowheader", { name: "bus", exact: true }) });
  await expect(row).toContainText("15:15");
  await component.getByRole("button", { name: "Options for Ports", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Paste rows", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");
  const card = component.locator(".spec-topology-card--interface");
  const image = card.locator(".spec-topology-card__preview img");
  await expect(image).toBeVisible();
  const previewRevision = (await stack.snapshot()).source_revision_hash;
  await card.getByRole("button", { name: "Options for circuit preview", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Expand", exact: true }).click();
  const expanded = page.getByRole("dialog", { name: "Interface preview (read-only)", exact: true });
  await expect(expanded.getByRole("img")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(card.getByRole("button", { name: "Options for circuit preview", exact: true })).toBeFocused();
  await card.getByRole("button", { name: "Options for circuit preview", exact: true }).click();
  const downloaded = page.waitForEvent("download");
  await page.getByRole("menu").getByRole("menuitem", { name: "Download SVG", exact: true }).click();
  const download = await downloaded;
  const svgPath = test.info().outputPath("component-interface.svg");
  await download.saveAs(svgPath);
  const originalSvg = await image.evaluate(element => fetch((element as HTMLImageElement).src).then(response => response.text()));
  expect(readFileSync(svgPath, "utf8")).toBe(originalSvg);
  for (const theme of ["clean", "obsidian"]) {
    await page.setViewportSize({ width: 1440, height: 900 });
    if (await page.locator("html").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /Switch theme/ }).click();
    for (const width of [1440, 1280, 1024, 390]) {
      await page.setViewportSize({ width, height: 900 });
      for (const panel of [false, true]) {
        if (panel) await page.locator("#editor-diagnostics-trigger").click();
        await expect.poll(async () => image.evaluate(element => {
          const img = element as HTMLImageElement;
          const card = img.closest("figure")!;
          const viewport = img.parentElement!;
          const box = img.getBoundingClientRect(), cb = card.getBoundingClientRect(), vb = viewport.getBoundingClientRect();
          const parentStyle = getComputedStyle(card.parentElement!);
          const available = card.parentElement!.clientWidth - parseFloat(parentStyle.paddingLeft) - parseFloat(parentStyle.paddingRight);
          return img.complete && box.width <= img.naturalWidth + 1 && box.height <= img.naturalHeight + 1
            && Math.abs(cb.width - available) <= 1
            && vb.height >= 119 && vb.height <= 321
            && box.left >= vb.left && box.right <= vb.right + 1 && box.top >= vb.top && box.bottom <= vb.bottom + 1;
        })).toBe(true);
        const contrast = await component.locator(".spec-hardware-controls > details > summary").first().evaluate(element => {
          const canvas = document.createElement("canvas"); canvas.width = canvas.height = 1;
          const context = canvas.getContext("2d")!;
          const luminance = (color: string) => {
            context.clearRect(0, 0, 1, 1); context.fillStyle = color; context.fillRect(0, 0, 1, 1);
            const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data).map(v => {
              const c = v / 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4;
            });
            return .2126 * r + .7152 * g + .0722 * b;
          };
          const color = luminance(getComputedStyle(element).color);
          const paper = luminance(getComputedStyle(element).getPropertyValue("--spec-paper"));
          return (Math.max(color, paper) + .05) / (Math.min(color, paper) + .05);
        });
        expect(contrast).toBeGreaterThanOrEqual(4.5);
        await page.screenshot({ path: test.info().outputPath(`refinements-${theme}-${width}-${panel ? "panel" : "document"}.png`), fullPage: true });
        if (panel) await page.getByRole("button", { name: "Close side panel", exact: true }).click();
      }
    }
  }
  expect((await stack.snapshot()).source_revision_hash).toBe(previewRevision);
});

for (const theme of ["clean", "obsidian"] as const) test(`@component-topology Circuit topology appears inside its Component (${theme})`, async ({ page, stack }) => {
  await newSpec(page, stack);
  await stack.commit([{ type: "create_entity", kind: "component", name: "Module" }]);
  let saved = await stack.snapshot();
  const ref = saved.components[0].ref;
  await stack.commit([{ type: "upsert_entity_section", parent: ref, section_type: "sv", payload: { content: "// Architecture reference" } }]);
  const section = page.locator(`#component-${ref.entity_id.replaceAll("_", "-")}`);
  await expect(section).toBeVisible();
  if (await page.locator("html").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /Switch theme/ }).click();
  await page.setViewportSize({ width: 540, height: 760 });
  const options = section.locator(".spec-section__header").first().getByRole("button", { name: /^Options for / });
  await options.click();
  await expect(page.getByRole("menu").getByRole("menuitem", { name: "Preview interface", exact: true })).toHaveCount(0);
  await page.getByRole("menu").getByRole("menuitem", { name: "Create internal Design…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Create internal Design", exact: true });
  await expect(dialog.getByLabel("Design name")).toBeFocused();
  const before = (await stack.snapshot()).source_revision_hash;
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  expect((await stack.snapshot()).source_revision_hash).toBe(before);
  await options.click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Create internal Design…", exact: true }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Save to narrative", exact: true })).toBeInViewport();
  await dialog.screenshot({ path: `${stack.directory}/internal-dialog-${theme}.png` });
  if (theme === "clean") {
    await page.route("**/transactions?**", async route => { await route.fetch(); await route.abort("failed"); await page.unroute("**/transactions?**"); });
    await dialog.getByRole("button", { name: "Save to narrative", exact: true }).click();
    await expect(dialog.getByRole("alert")).toContainText("Could not confirm creation");
    await expect(dialog.getByLabel("Design name")).toBeDisabled();
  }
  await dialog.getByRole("button", { name: "Save to narrative", exact: true }).click();
  await expect(dialog).toBeHidden();
  saved = await stack.snapshot();
  expect(saved.designs).toHaveLength(1);
  expect(saved.entry_designs).toHaveLength(0);
  expect(saved.entity_sections).toHaveLength(0);
  await expect(section).toContainText("Reference SystemVerilog");
  const designAnchor = `design-${saved.designs[0].ref.entity_id.replaceAll("_", "-")}`;
  const internal = section.locator(`#${designAnchor}`);
  await expect(internal.getByRole("heading", { name: "Circuit topology", exact: true })).toBeVisible();
  await expect(page.locator(`.spec-toc a[href="#${designAnchor}"]`)).toHaveCount(0);
  await expect(page.locator("#designs")).toContainText("Top-level Designs");
  await expect(page.getByRole("combobox", { name: "Internal Design", exact: true })).toHaveCount(0);
  await page.screenshot({ path: `${stack.directory}/internal-${theme}.png`, fullPage: true });
  await openSpec(page, stack);
  expect((await stack.snapshot()).component_compositions).toHaveLength(1);
  await expect(internal).toBeVisible();
});

test("top-level interface and instance parameter mappings survive circuit saves @spec-editor-actions", async ({ page, stack }) => {
  await stack.start("circuit"); await stack.start("circuit-ui");
  await newSpec(page, stack);
  await stack.commit([{ type: "create_entity", kind: "design", name: "System" }, { type: "create_entity", kind: "component", name: "Buffer" }]);
  let saved = await stack.snapshot();
  const design = saved.designs[0].ref, component = saved.components[0];
  await stack.commit([{ type: "update_parameter", component: component.ref, parameter: { name: "WIDTH", rtl_type: "int unsigned", value: "4", description: "Data width" } },
    { type: "add_component_port", component: component.ref, port: { name: "a", family: "wire", direction: "in", range: "WIDTH-1:0" } }]);
  await openSpec(page, stack);
  const section = page.locator(`#design-${design.entity_id.replaceAll("_", "-")}`);
  await expect(section.getByRole("button", { name: "Edit Design interface…", exact: true })).toHaveCount(0);
  await section.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menuitem", { name: "Edit Design interface…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Edit Design interface", exact: true });
  await dialog.getByRole("button", { name: "Add parameter", exact: true }).click();
  const parameter = dialog.getByRole("group", { name: "Parameter 1", exact: true });
  await parameter.getByLabel("Parameter ID", { exact: true }).fill("DATA_WIDTH");
  await parameter.getByLabel("Default expression", { exact: true }).fill("8");
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  const port = dialog.getByRole("group", { name: "Port 1", exact: true });
  await port.getByLabel("Port ID", { exact: true }).fill("a");
  await port.getByLabel("Range", { exact: true }).fill("DATA_WIDTH-1:0");
  await dialog.getByRole("button", { name: "Save interface to Spec", exact: true }).click();
  await expect(dialog).toBeHidden();
  await stack.commit([{ type: "upsert_instance", design, instance: { name: "u", component_vlnv: component.vlnv } }]);
  await section.getByRole("button", { name: "Options for instance u", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Edit parameters…", exact: true }).click();
  const mappings = page.getByRole("dialog", { name: "Parameters for u", exact: true });
  await mappings.getByLabel("WIDTH", { exact: true }).fill("DATA_WIDTH");
  await mappings.getByRole("button", { name: "Save parameters to Spec", exact: true }).click();
  await expect(mappings).toBeHidden();
  await stack.commit([{ type: "upsert_connection", design, connection: { name: "input", kind: "ad_hoc", port_endpoints: [{ instance_name: "u", port_name: "a" }], external_ports: [{ port_name: "a" }] } }]);
  const launched = await stack.json("/circuit-designer/launch", { entity_kind: "design", entity_id: design.entity_id });
  expect(launched.source_binding.capabilities).toContain("boundary-ports");
  const circuit = await page.context().newPage();
  await circuit.goto(launched.editor_url);
  await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
  await circuit.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await circuit.getByRole("menuitem", { name: "Begin editing", exact: true }).click();
  if (await circuit.getByRole("button", { name: "Panels", exact: true }).getAttribute("aria-expanded") === "false") await circuit.getByRole("button", { name: "Panels", exact: true }).click();
  await circuit.getByRole("button", { name: "Add port to Design", exact: true }).click();
  await circuit.getByRole("dialog", { name: "Add port", exact: true }).getByRole("button", { name: "Add port", exact: true }).click();
  await circuit.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(circuit.locator(".notice")).toContainText(/saved/i);
  saved = await stack.snapshot();
  expect(saved.designs[0].ports[0].range).toBe("DATA_WIDTH-1:0");
  expect(saved.designs[0].instances[0].parameter_values).toEqual([["WIDTH", "DATA_WIDTH"]]);
  await circuit.close();
  await openSpec(page, stack);
  await expect(section).toContainText("DATA_WIDTH-1:0");
});

test("@component-topology edits Component ports shared with Circuit Designer @spec-editor-actions", async ({ page, stack }) => {
  await stack.start("circuit"); await stack.start("circuit-ui");
  await newSpec(page, stack);
  const section = await addComponent(page, stack);
  const ref = (await stack.snapshot()).components[0].ref;
  const internalId = "design_boundary_impl";
  await stack.commit([{ type: "create_internal_design", component: ref, design_id: internalId, name: "Boundary implementation" }]);
  await expect(section.getByText("These ports also appear on the circuit boundary.")).toBeVisible();
  await expect(section.getByRole("link", { name: "Boundary implementation", exact: true })).toHaveCount(0);
  await expect(section.getByRole("button", { name: "Edit boundary ports in Circuit Designer", exact: true })).toHaveCount(0);
  const internal = page.locator(`[data-source-target-id="${internalId}"]`);
  await internal.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await expect(page.getByRole("menuitem", { name: "Edit Design interface…", exact: true })).toHaveCount(0);
  await page.keyboard.press("Escape");

  await section.getByRole("button", { name: "Options for Ports", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: "Add port", exact: true })).toBeEnabled();
  const launch = page.waitForRequest(request => request.url().includes("/circuit-designer/launch") && request.method() === "POST");
  const opened = page.waitForEvent("popup");
  await page.getByRole("menuitem", { name: "Edit boundary ports in Circuit Designer", exact: true }).click();
  expect((await launch).postDataJSON()).toMatchObject({ entity_kind: "design", entity_id: internalId });
  const circuit = await opened;
  await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
  await circuit.getByRole("button", { name: "Begin editing", exact: true }).click();
  if (await circuit.getByRole("button", { name: "Panels", exact: true }).getAttribute("aria-expanded") === "false") await circuit.getByRole("button", { name: "Panels", exact: true }).click();
  await circuit.getByRole("button", { name: "Add port to Design", exact: true }).click();
  const dialog = circuit.getByRole("dialog", { name: "Add port", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("from_circuit");
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  await circuit.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(circuit.locator(".notice")).toContainText(/saved/i);
  await circuit.close();

  await openSpec(page, stack);
  const portOption = section.getByRole("button", { name: "Options for port from_circuit", exact: true });
  await portOption.press("Enter");
  await page.getByRole("menu", { name: "Options for port from_circuit", exact: true }).getByRole("menuitem", { name: "Edit", exact: true }).click();
  const editor = section.locator(".spec-port-editor");
  await editor.getByLabel("Range", { exact: true }).fill("7:0");
  await editor.getByLabel("Description", { exact: true }).fill("Edited in Spec Editor");
  const save = editor.getByRole("button", { name: "Save to Spec", exact: true });
  await save.click();
  const row = section.getByRole("row").filter({ has: page.getByRole("rowheader", { name: "from_circuit", exact: true }) });
  await expect(row).toContainText("7:0");

  await section.getByRole("button", { name: "Options for Ports", exact: true }).press("Enter");
  await page.getByRole("menuitem", { name: "Add port", exact: true }).click();
  await editor.getByLabel("Port ID", { exact: true }).fill("from_spec");
  await save.click();
  await expect(section.getByRole("rowheader", { name: "from_spec", exact: true })).toBeVisible();

  await portOption.press("Enter");
  page.once("dialog", confirmation => confirmation.accept());
  await page.getByRole("menuitem", { name: "Delete port", exact: true }).click();
  await expect(portOption).toHaveCount(0);
  await openSpec(page, stack);
  expect((await stack.snapshot()).components[0].ports.map((port: any) => port.name)).toEqual(["from_spec"]);
});

test("@component-topology deletes the internal Design of a Component with ad-hoc wires @spec-editor-actions", async ({ page, stack }) => {
  await newSpec(page, stack);
  const section = await addComponent(page, stack);
  const component = (await stack.snapshot()).components[0];
  const wire = { name: "enable", family: "wire", direction: "in" };
  await stack.commit([
    { type: "create_entity", kind: "component", name: "Child" },
    { type: "add_component_port", component: component.ref, port: wire },
    { type: "create_internal_design", component: component.ref, design_id: "design_wired_impl", name: "Wired implementation" },
  ]);
  const seeded = await stack.snapshot();
  const child = seeded.components.find((item: any) => item.display_name === "Child");
  const design = seeded.designs[0].ref;
  await stack.commit([
    { type: "add_component_port", component: child.ref, port: wire },
    { type: "upsert_instance", design, instance: { name: "u0", component_vlnv: child.vlnv } },
    { type: "upsert_connection", design, connection: { name: "net_enable", kind: "ad_hoc", port_endpoints: [{ instance_name: "u0", port_name: "enable" }], external_ports: [{ port_name: "enable" }] } },
  ]);
  const internal = page.locator(`[data-source-target-id="${design.entity_id}"]`);
  await internal.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).press("Enter");
  const menu = page.getByRole("menu");
  const activity = menu.getByRole("menuitem", { name: "Generate SystemC AT skeleton", exact: true });
  await expect(activity).toBeDisabled();
  await expect(activity).toHaveAttribute("title", /net_enable is ad-hoc; only TLM interfaces are supported/);
  await expect(menu).not.toContainText("only TLM interfaces are supported");
  page.once("dialog", async confirmation => {
    expect(confirmation.message()).toContain("Component and ports are kept");
    await confirmation.accept();
  });
  await menu.getByRole("menuitem", { name: "Delete circuit topology", exact: true }).click();
  await expect(internal).toHaveCount(0);
  await expect(section.getByRole("rowheader", { name: "enable", exact: true })).toBeVisible();
  await openSpec(page, stack);
  const saved = await stack.snapshot();
  expect(saved.designs).toEqual([]);
  expect(saved.component_compositions).toEqual([]);
  expect(saved.components).toHaveLength(2);
});

test("deletes an unused Component and identifies a used Component's dependency @spec-editor-actions", async ({ page, stack }) => {
  await newSpec(page, stack);
  const unused = await addComponent(page, stack);
  await stack.commit([{ type: "create_entity", kind: "component", name: "Buffer" }, { type: "create_entity", kind: "design", name: "System" }]);
  const saved = await stack.snapshot();
  const buffer = saved.components.find((item: any) => item.display_name === "Buffer");
  await stack.commit([{ type: "upsert_instance", design: saved.designs[0].ref, instance: { name: "u0", component_vlnv: buffer.vlnv } }]);
  const used = page.locator(`[data-source-target-id="${buffer.ref.entity_id}"]`);
  const options = (section: Locator) => section.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / });
  const deleteComponent = async (section: Locator, confirmed: boolean) => {
    await options(section).press("Enter");
    page.once("dialog", dialog => confirmed ? dialog.accept() : dialog.dismiss());
    await page.getByRole("menuitem", { name: "Delete Component", exact: true }).click();
  };
  await deleteComponent(used, true);
  await expect(page.getByRole("menu").getByRole("alert")).toContainText('Instance "u0" in Design "System"');
  await expect(used).toBeVisible();
  await options(used).press("Escape");
  await expect(page.getByRole("menu", { name: "Options for Buffer", exact: true })).toBeHidden();
  await deleteComponent(unused, false);
  await expect(unused).toBeVisible();
  await options(unused).press("Escape");
  await deleteComponent(unused, true);
  await expect(unused).toHaveCount(0);
  await openSpec(page, stack);
  await expect(unused).toHaveCount(0);
  await expect(used).toBeVisible();
});

test("renames a connected instance and preserves a stale draft @spec-editor-actions", async ({ page, stack }) => {
  await newSpec(page, stack);
  await stack.commit([{ type: "create_entity", kind: "design", name: "System" }, { type: "create_entity", kind: "component", name: "Buffer" }]);
  const saved = await stack.snapshot();
  const design = saved.designs[0].ref;
  const component = saved.components[0];
  await stack.commit([
    { type: "update_parameter", component: component.ref, parameter: { name: "WIDTH", rtl_type: "int unsigned", value: "1" } },
    { type: "add_component_port", component: component.ref, port: { name: "a", family: "wire", direction: "in", range: "WIDTH-1:0" } },
    { type: "set_design_interface", design, parameters: [], ports: [{ name: "a", direction: "in", range: "3:0", description: "" }] },
    { type: "upsert_instance", design, instance: { name: "u0", component_vlnv: component.vlnv, parameter_values: { WIDTH: "4" } } },
    { type: "upsert_connection", design, connection: { name: "input", kind: "ad_hoc", port_endpoints: [{ instance_name: "u0", port_name: "a" }], external_ports: [{ port_name: "a" }] } },
  ]);
  const options = page.getByRole("button", { name: "Options for instance u0", exact: true });
  const form = page.getByRole("form", { name: "Rename instance u0", exact: true });
  const id = form.getByLabel("Instance ID", { exact: true });
  const save = form.getByRole("button", { name: "Save to Spec", exact: true });
  const startRename = async () => {
    await options.click();
    await page.getByRole("menuitem", { name: "Rename instance…", exact: true }).click();
    await expect(id).toHaveValue("u0");
  };
  const before = (await stack.snapshot()).source_revision_hash;
  await startRename();
  await save.click();
  await expect(form).toHaveCount(0);
  expect((await stack.snapshot()).source_revision_hash).toBe(before);

  await startRename();
  await id.fill("bad id");
  await save.click();
  await expect(form.getByRole("alert")).toContainText("XML-compatible identifier");
  await id.fill("rx");
  await stack.commit([{ type: "set_entity_metadata", entity: design, description: "Saved during rename" }]);
  await save.click();
  await expect(form.getByRole("alert")).toContainText("preserved draft");
  await expect(id).toHaveValue("rx");
  await page.getByRole("button", { name: "Use reviewed revision for next save", exact: true }).click();
  await save.click();
  await expect(page.getByRole("button", { name: "Options for instance rx", exact: true })).toBeVisible();
  await openSpec(page, stack);
  await expect(page.getByRole("button", { name: "Options for instance rx", exact: true })).toBeVisible();
  const [reopened] = (await stack.snapshot()).designs;
  expect(reopened.instances[0].parameter_values).toEqual([["WIDTH", "4"]]);
  expect(reopened.connections[0].port_endpoints[0]).toMatchObject({ instance_name: "rx", port_name: "a" });
});

for (const theme of ["clean", "obsidian"] as const) test(`@component-topology Close Spec releases linked editing and banners remain readable (${theme})`, async ({ page, browser, stack }) => {
  await stack.start("circuit"); await stack.start("circuit-ui");
  await newSpec(page, stack);
  await stack.commit([{ type: "create_entity", kind: "design", name: "Shared system" }]);
  const saved = await stack.snapshot();
  const originalBytes = readFileSync(stack.path());
  const launched = await stack.json("/circuit-designer/launch", { entity_kind: "design", entity_id: saved.designs[0].ref.entity_id });
  const circuit = await page.context().newPage(); await circuit.goto(launched.editor_url);
  await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
  await circuit.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await circuit.getByRole("menuitem", { name: "Begin editing", exact: true }).click();
  await circuit.getByRole("menuitem", { name: "Components", exact: true }).click();
  await circuit.getByRole("menuitem", { name: "Add new component", exact: true }).click();
  const create = circuit.getByRole("dialog", { name: "Add new component", exact: true });
  await create.getByLabel("Name", { exact: true }).fill("Private child");
  await create.getByRole("button", { name: "Add new component", exact: true }).click();
  await expect(circuit.locator(".react-flow__node")).toHaveCount(1);
  const otherContext = await browser.newContext(); const other = await otherContext.newPage();
  try {
    await other.goto(`${stack.spec}/editor?owner_document_key=${saved.owner_document_key}`);
    await expect(other.locator(".app-refresh-notice")).toContainText("read-only");
    await expect(other.locator(".app-refresh-notice")).toContainText("Spec Editor");
    if (await other.locator("html").getAttribute("data-theme") !== theme) await other.getByRole("button", { name: /Switch theme/ }).click();
    await other.getByRole("button", { name: "Resume editing", exact: true }).click();
    await expect(other.locator(".app-error")).toContainText("still in use");
    for (const selector of [".app-error", ".app-refresh-notice"]) {
      const ratio = await other.locator(selector).evaluate(element => {
        const style = getComputedStyle(element);
        const rgb = (value: string) => (value.match(/[\d.]+/g) || []).slice(0, 3).map(Number).map(c => { c /= 255; return c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4; });
        const luminance = (value: string) => { const [r,g,b] = rgb(value); return .2126*r + .7152*g + .0722*b; };
        const a = luminance(style.color), b = luminance(style.backgroundColor); return (Math.max(a,b)+.05)/(Math.min(a,b)+.05);
      });
      expect(ratio).toBeGreaterThanOrEqual(4.5);
    }
    await other.setViewportSize({ width: 540, height: 760 });
    await other.screenshot({ path: `${stack.directory}/access-${theme}.png` });
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Close Spec", exact: true }).click();
    await expect(page.locator(".spec-paper")).toHaveCount(0);
    expect(new URL(page.url()).searchParams.has("owner_document_key")).toBe(false);
    expect(await page.evaluate(() => sessionStorage.getItem("spec2gds.spec.selection"))).toBeNull();
    await expect(circuit.locator(".notice")).toContainText("Spec editing ended", { timeout: 12_000 });
    await expect(circuit.getByRole("button", { name: "Save to Spec", exact: true })).toBeDisabled();
    await expect(circuit.locator(".react-flow__node")).toHaveCount(1);
    await other.getByRole("button", { name: "Resume editing", exact: true }).click();
    await expect(other.locator(".app-refresh-notice")).toHaveCount(0);
    expect(readFileSync(stack.path())).toEqual(originalBytes);
    await page.reload(); await expect(page.locator(".spec-paper")).toHaveCount(0);
  } finally { await circuit.close(); await otherContext.close(); }
});


test("Close Spec preserves inline drafts and retries uncertain closure", async ({ page, browser, stack }) => {
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const original = readFileSync(stack.path());
  await component.getByRole("button", { name: "Options for Ports", exact: true }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Add port", exact: true }).click();
  const draft = component.locator(".spec-port-editor");
  await draft.getByLabel("Port ID").fill("private_input");
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Close Spec", exact: true }).click();
  await expect(page.locator(".app-error")).toContainText("Save or cancel your draft");
  await expect(draft.getByLabel("Port ID")).toHaveValue("private_input");
  expect(readFileSync(stack.path())).toEqual(original);
  await draft.getByRole("button", { name: "Cancel", exact: true }).click();
  let requests = 0;
  await page.route("**/documents/edit-access/end-session?**", async route => { requests++; await route.fetch(); await route.abort("failed"); await page.unroute("**/documents/edit-access/end-session?**"); });
  await page.getByRole("menuitem", { name: "File", exact: true }).click();
  await page.getByRole("menuitem", { name: "Close Spec", exact: true }).click();
  // The response can fail before or after the lease event confirms the end of editing.
  await expect(page.locator(".app-error")).toContainText(/Could not confirm closure|editing session ended/);
  await expect(component).toBeVisible();
  expect(requests).toBe(1);
  const otherContext = await browser.newContext(); const other = await otherContext.newPage();
  try {
    const saved = await stack.snapshot();
    await other.goto(`${stack.spec}/editor?owner_document_key=${saved.owner_document_key}`);
    await expect(other.locator(".spec-paper")).toBeVisible();
    await expect(other.locator(".app-refresh-notice")).toHaveCount(0);
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Close Spec", exact: true }).click();
    await expect(page.locator(".spec-paper")).toHaveCount(0);
    await expect(other.locator(".app-refresh-notice")).toHaveCount(0);
    expect(readFileSync(stack.path())).toEqual(original);
  } finally { await otherContext.close(); }
});

test("authors and reopens a packed struct port", async ({ page, stack }) => {
  await newSpec(page, stack);
  await page.getByRole("button", { name: "Options for Overview" }).click();
  await page.getByRole("menuitem", { name: "Edit struct types and Spec parameters" }).click();
  const catalogue = page.getByRole("dialog", { name: "Struct types and Spec parameters" });
  await catalogue.getByRole("button", { name: "Add type", exact: true }).click();
  await catalogue.getByLabel("Type ID", { exact: true }).fill("packet_t");
  await catalogue.getByLabel("Type parameter IDs").fill("WIDTH");
  await catalogue.getByLabel("Member ID").fill("data");
  await catalogue.getByLabel("Range", { exact: true }).fill("WIDTH-1:0");
  await catalogue.getByRole("button", { name: "Add Spec parameter", exact: true }).click();
  await catalogue.getByLabel("Parameter ID", { exact: true }).fill("BASE_WIDTH");
  await catalogue.getByLabel("Value", { exact: true }).fill("16");
  await catalogue.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(catalogue).toBeHidden();

  const component = await addComponent(page, stack);
  await component.getByRole("button", { name: "Options for Ports", exact: true }).click();
  await page.getByRole("menuitem", { name: "Add structured port", exact: true }).click();
  const draft = component.locator(".spec-port-editor");
  await draft.getByLabel("Port ID").fill("request");
  await draft.getByLabel("Port type").selectOption("packet_t");
  await draft.getByLabel("WIDTH", { exact: true }).fill("BASE_WIDTH");
  await draft.getByRole("button", { name: "Resolve member ranges" }).click();
  await expect(draft.getByRole("list", { name: "Resolved member ranges" })).toContainText("data [15:0] · 16 bits");
  await draft.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(component.locator(".spec-port-row")).toContainText("packet_t");
  const saved = await stack.snapshot();
  expect(saved.components[0].ports[0]).toMatchObject({
    name: "request", type_id: "packet_t", bindings: { WIDTH: "BASE_WIDTH" },
  });
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("<ipxact:subPort>");
  await stack.restart("spec");
  await openSpec(page, stack);
  await expect(component.locator(".spec-port-row")).toContainText("packet_t");
});

test("Release editing frees access live and Take over editing fences the previous tab", async ({ page, browser, stack }) => {
  await stack.start("circuit"); await stack.start("circuit-ui");
  await newSpec(page, stack);
  const component = await addComponent(page, stack);
  const saved = await stack.snapshot();
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  const circuit = await otherContext.newPage();
  try {
    // Second Spec Editor browser sees who holds edit access and a countdown.
    await other.goto(`${stack.spec}/editor?owner_document_key=${saved.owner_document_key}`);
    await expect(other.locator(".app-refresh-notice")).toContainText("read-only");
    await expect(other.locator(".app-refresh-notice")).toContainText("Spec Editor");
    await expect(other.locator(".app-refresh-notice")).toContainText(/expires in/);

    // Explicit Release editing in the first tab frees the Spec immediately (no 300 s wait).
    await page.getByRole("button", { name: "Release editing", exact: true }).click();
    await expect(page.locator(".app-refresh-notice")).toContainText("No active editor");
    await expect(other.locator(".app-refresh-notice")).toContainText("No active editor", { timeout: 10_000 });
    await other.getByRole("button", { name: "Resume editing", exact: true }).click();
    await expect(other.locator(".app-refresh-notice")).toHaveCount(0);

    // Leaf Component launched while the first tab is read-only must not falsely report a preserved draft.
    const launched = await stack.json("/circuit-designer/launch", { entity_kind: "component", entity_id: saved.components[0].ref.entity_id });
    await circuit.goto(launched.editor_url);
    await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
    await expect(circuit.locator(".notice")).not.toContainText("private draft is preserved");
    await circuit.getByRole("button", { name: "Take over editing", exact: true }).click();
    await circuit.getByRole("dialog").getByRole("button", { name: "Take over editing", exact: true }).click();
    await expect(circuit.getByRole("button", { name: "Add Circuit", exact: true })).toBeVisible({ timeout: 10_000 });

    // First Spec Editor tab can take over from Circuit Designer and unlock Wire ports immediately.
    await expect(page.locator(".app-refresh-notice")).toContainText("Circuit Designer", { timeout: 10_000 });
    await page.getByRole("button", { name: "Take over editing", exact: true }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Take over editing", exact: true }).click();
    await expect(page.locator(".app-refresh-notice")).toHaveCount(0);
    await expect(component.getByRole("button", { name: "Options for Ports", exact: true })).toBeVisible();
  } finally {
    await circuit.close();
    await otherContext.close();
  }
});
