import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { simpleDocumentFixture } from "../../../circuit-designer/packages/core/src/fixtures.js";
import { test, expect, openSpec, root, type Stack } from "./fixtures.js";
import type { Page } from "@playwright/test";

async function menu(page: Page, name: string, action: string | RegExp): Promise<void> {
  await page.getByRole("menuitem", { name, exact: true }).click();
  await page.getByRole("menuitem", typeof action === "string" ? { name: action, exact: true } : { name: action }).click();
}
async function approveSharedInterfaceChange(page: Page): Promise<void> {
  const approval = page.getByRole("dialog", { name: "Approve shared Component interface changes?" });
  await approval.getByRole("button", { name: "Approve and save to Spec" }).click();
}
async function localComponent(page: Page, name: string): Promise<void> {
  await menu(page, "Components", "Add new component");
  await page.getByLabel("Name", { exact: true }).fill(name);
  await page.getByRole("dialog", { name: "Add new component" }).getByRole("button", { name: "Add new component", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
}
async function sourceDesign(stack: Stack): Promise<any> {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "circuit_source", title: "Coverage authoring" });
  const snapshot = (await stack.commit([{ type: "create_entity", kind: "design", name: "top" }], created)).snapshot;
  return snapshot;
}
async function launch(page: Page, stack: Stack, kind: string, id: string): Promise<any> {
  const launched = await stack.json("/circuit-designer/launch", { entity_kind: kind, entity_id: id });
  await page.goto(launched.editor_url);
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  return launched;
}

const circuitButton = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const createComponentDialog = (page: Page) => page.getByRole("dialog", { name: "Add new component", exact: true });
const submitComponent = (page: Page) => createComponentDialog(page).getByRole("button", { name: "Add new component", exact: true });
const instanceDialog = (page: Page) => page.getByRole("dialog", { name: "Place Instance", exact: true });

async function placeInstance(page: Page, component: string, name?: string) {
  await circuitButton(page, "Place Instance").click();
  const dialog = instanceDialog(page);
  await dialog.getByRole("combobox", { name: "Component", exact: true }).selectOption({ label: component });
  if (name) {
    await dialog.getByText("Instance options", { exact: true }).click();
    await dialog.getByLabel("Instance name (optional)").fill(name);
  }
  await dialog.getByRole("button", { name: "Place Instance", exact: true }).click();
}

const circuitTerminal = (page: Page, key: string) => page.locator(`.react-flow__handle[data-terminal-id="${key}"]`);

async function addLocalPort(page: Page, name: string, direction = "input", width = "1") {
  const dialog = page.getByRole("dialog", { name: "Add new component", exact: true });
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  const row = dialog.getByRole("group", { name: /^Port \d+$/ }).last();
  await expect(row.getByLabel("Port name")).toBeFocused();
  await row.getByLabel("Port name").fill(name);
  await row.getByLabel("Direction").selectOption(direction);
  await row.getByLabel("Wire width or range").fill(width);
  return row;
}

async function canvasViewport(page: Page) {
  return page.locator(".react-flow__viewport").evaluate(element => {
    const viewport = new DOMMatrix(getComputedStyle(element).transform);
    return { x: viewport.e, y: viewport.f, zoom: viewport.a };
  });
}

test("@component-topology child Design navigation opens the shared implementation and restores the parent", async ({ page, stack, request }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const source = await stack.snapshot();
  const composition = source.component_compositions[0];
  const composite = source.components.find((item: any) => item.ref.entity_id === composition.component.entity_id);
  const leaf = source.components.find((item: any) => item.ref.entity_id !== composition.component.entity_id);
  const parentId = "navigation_parent";
  const snapshot = (await stack.commit([
    { type: "create_entity", kind: "design", name: "Navigation parent", entity_id: parentId },
    ...[["u_left", composite.vlnv], ["u_right", composite.vlnv], ["u_leaf", leaf.vlnv]].map(([name, vlnv]) => ({
      type: "upsert_instance", design: `design:${parentId}`, instance: { name, component_vlnv: vlnv },
    })),
  ], source)).snapshot;
  const parent = await launch(page, stack, "design", parentId);
  const titles = page.locator(".cd-node__title");
  await expect(titles).toHaveText(["u_left", "u_right", "u_leaf"]);
  const title = (name: string) => titles.filter({ hasText: name });
  await expect(title("u_left")).toHaveAttribute("title", new RegExp(composite.display_name));
  await title("u_leaf").dblclick();
  await page.getByRole("dialog", { name: /Add an implementation/ }).getByRole("button", { name: "View Component interface" }).click();
  await expect(circuitButton(page, "Add Circuit")).toBeVisible();
  await circuitButton(page, "Back to parent").click();
  await title("u_left").scrollIntoViewIfNeeded();
  const parentViewport = await canvasViewport(page);
  await title("u_left").dblclick();
  const back = circuitButton(page, "Back to parent");
  await expect(back).toBeVisible();
  await expect(circuitTerminal(page, "leaf0:irq_in")).toBeVisible();
  const childId = new URL(page.url()).searchParams.get("document_id");
  const binding = await request.get(`${stack.circuit}/api/circuit-designer/v1/documents/${childId}/source-binding`);
  expect((await binding.json()).editable_design_id).toBe(composition.internal_design.entity_id);

  // Clean lease in child auto-releases and returns to parent cleanly.
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
  await back.click();
  await expect(title("u_left")).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="u_left"]')).toHaveClass(/selected/);
  await expect.poll(() => canvasViewport(page)).toEqual(parentViewport);
  const childLockAfterCleanReturn = await (await request.get(`${stack.circuit}/api/circuit-designer/v1/documents/${childId}/lock`)).json();
  expect(childLockAfterCleanReturn.lease).toBeNull();

  // Reopen child, make dirty edit, test Discard & go back, then Save & go back.
  await title("u_left").dblclick();
  await expect(back).toBeVisible();
  await circuitButton(page, "Add port to Design").click();
  await page.getByRole("dialog", { name: "Add port", exact: true }).getByLabel("Name", { exact: true }).fill("discarded_port");
  await page.getByRole("dialog", { name: "Add port", exact: true }).getByRole("button", { name: "Add port", exact: true }).click();
  await back.click();
  const dirtyDialog = page.getByRole("dialog", { name: "Unsaved changes in child Design", exact: true });
  await expect(dirtyDialog).toBeVisible();
  await dirtyDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(dirtyDialog).toBeHidden();
  await expect(circuitTerminal(page, "boundary:discarded_port")).toBeVisible();
  await back.click();
  await dirtyDialog.getByRole("button", { name: "Discard & go back", exact: true }).click();
  await expect(title("u_left")).toBeVisible();
  expect((await stack.snapshot()).source_revision_hash).toBe(snapshot.source_revision_hash);

  // Reopen child, make dirty edit, and use Save & go back to commit and reload parent.
  await title("u_left").dblclick();
  await expect(back).toBeVisible();
  await circuitButton(page, "Add port to Design").click();
  await page.getByRole("dialog", { name: "Add port", exact: true }).getByRole("button", { name: "Add port", exact: true }).click();
  await back.click();
  await expect(dirtyDialog).toBeVisible();
  await dirtyDialog.getByRole("button", { name: "Save & go back", exact: true }).click();
  await approveSharedInterfaceChange(page);
  await expect(title("u_left")).toBeVisible();
  const saved = await stack.snapshot();
  expect(saved.source_revision_hash).not.toBe(snapshot.source_revision_hash);
  await expect(page.locator('.react-flow__node[data-id="u_left"]')).toHaveClass(/selected/);
  await expect.poll(() => canvasViewport(page)).toEqual(parentViewport);
  const parentBinding = await request.get(`${stack.circuit}/api/circuit-designer/v1/documents/${parent.document_id}/source-binding`);
  expect((await parentBinding.json()).base_source_revision_hash).toBe(saved.source_revision_hash);
  await title("u_right").click();
  await menu(page, "Instances", "Open Component");
  await expect(back).toBeVisible();
  expect(new URL(page.url()).searchParams.get("document_id")).toBe(childId);
});

test("@component-topology opens a new nested Component only after its parent save is confirmed", async ({ page, stack }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const before = await stack.snapshot();
  const parent = before.component_compositions[0].internal_design;
  const launched = await launch(page, stack, "design", parent.entity_id);
  await circuitButton(page, "Add new component").click();
  await createComponentDialog(page).getByLabel("Name", { exact: true }).fill("Nested Probe");
  await submitComponent(page).click();
  const block = page.locator('.react-flow__node[data-id="nested_probe"]');
  const node = block.locator(".cd-node__title");
  await circuitButton(page, "Fit circuit").click();
  await expect(block).toBeInViewport();
  await block.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Open Component", exact: true }).click();
  const confirm = page.getByRole("dialog", { name: "Save changes and open Component?" });
  await confirm.getByRole("button", { name: "Cancel", exact: true }).click();
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  await expect(node).toBeVisible();

  await page.route("**/source/commit", async route => {
    const saved = await route.fetch();
    expect(saved.ok()).toBe(true);
    await route.abort("failed");
  }, { times: 1 });
  await node.dblclick();
  const saveAndOpen = confirm.getByRole("button", { name: "Save to Spec and open", exact: true });
  await saveAndOpen.click();
  await expect(page.locator(".save-error")).toContainText("could not be confirmed");
  await expect(circuitButton(page, "Back to parent")).toHaveCount(0);
  await expect(node).toBeVisible();

  await node.dblclick();
  await saveAndOpen.click();
  const choice = page.getByRole("dialog", { name: /Add an implementation for Nested Probe/ });
  await choice.getByRole("button", { name: "Add Circuit" }).click();
  const back = circuitButton(page, "Back to parent");
  await expect(back).toBeVisible();
  await expect(page.locator(".notice")).toContainText("Private internal Design opened");
  const saved = await stack.snapshot();
  const child = saved.components.find((item: any) => item.display_name === "Nested Probe");
  expect(saved.components.filter((item: any) => item.vlnv === child.vlnv)).toHaveLength(1);
  expect(saved.designs.find((item: any) => item.ref.entity_id === parent.entity_id).instances).toContainEqual(
    expect.objectContaining({ name: "nested_probe", component_vlnv: child.vlnv }),
  );
  expect(saved.component_compositions.some((item: any) => item.component.entity_id === child.ref.entity_id)).toBe(false);
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  expect((await stack.snapshot()).component_compositions).toContainEqual(expect.objectContaining({ component: child.ref }));
  await back.click();
  await expect(page).toHaveURL(launched.editor_url);
  await expect(block).toHaveClass(/selected/);
});

test("@component-systemverilog @editing-fixes saves one shared Component body and preserves rejected or cancelled drafts", async ({ page, context, stack }) => {
  const snapshot = await sourceDesign(stack);
  const parent = await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  await localComponent(page, "Shared RTL");
  await placeInstance(page, "Shared RTL", "u_shared");
  const first = page.locator('.react-flow__node[data-id="shared_rtl"]');
  const second = page.locator('.react-flow__node[data-id="u_shared"]');
  await circuitButton(page, "Fit circuit").click();
  await first.press("Shift+F10");
  await page.getByRole("menuitem", { name: "Open Component", exact: true }).click();
  await circuitButton(page, "Save to Spec and open").click();
  const choice = page.getByRole("dialog", { name: /Add an implementation for Shared RTL/ });
  await choice.getByRole("button", { name: "Add SV" }).click();
  const body = page.getByLabel("SystemVerilog module body", { exact: true });
  const save = circuitButton(page, "Save to Spec");
  await expect(body).toBeVisible();
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  await expect(page.getByRole("region", { name: "Component ports" })).toHaveCount(0);
  await expect(save).toBeDisabled();
  await expect(page).toHaveURL(parent.editor_url);
  await expect(first).toHaveClass(/selected/);
  const before = stack.archive(stack.path());
  await body.fill("module extra; endmodule");
  await expect(save).toBeEnabled();
  await save.click();
  await expect(page.locator(".save-error")).toContainText("module bodies");
  expect(stack.archive(stack.path())).toEqual(before);
  await expect(body).toHaveText("module extra; endmodule");

  await body.fill("// shared implementation");
  await page.route("**/source/systemverilog", async route => {
    expect((await route.fetch()).ok()).toBe(true);
    await route.abort("failed");
  }, { times: 1 });
  await save.click();
  await expect(page.locator(".save-error")).toContainText("Could not confirm the save");
  await save.click();
  await expect(page.locator(".notice")).toContainText("SystemVerilog saved to Spec");
  await expect(body).toHaveText("// shared implementation");
  await expect(page).toHaveURL(parent.editor_url);
  await expect(first).toHaveClass(/selected/);
  const saved = stack.archive(stack.path());
  expect(Object.entries(saved).filter(([name]) => name.endsWith(".sv"))).toEqual([
    ["annotations/entity-sections/sv/section_sv_shared_rtl.sv", "// shared implementation"],
  ]);

  await circuitButton(page, "Close SystemVerilog panel").click();
  await second.locator(".cd-node__title").dblclick();
  await expect(body).toHaveText("// shared implementation");
  await expect(save).toBeVisible();
  await body.fill("// discard");
  await circuitButton(page, "Close SystemVerilog panel").click();
  await page.getByRole("dialog", { name: "Discard SystemVerilog changes?" }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(body).toHaveText("// discard");
  await circuitButton(page, "Cancel changes").click();
  await expect(body).toHaveText("// shared implementation");
  expect(stack.archive(stack.path())).toEqual(saved);

  const specPage = await context.newPage();
  await openSpec(specPage, stack);
  await expect(specPage.locator(".spec-sv-source")).toContainText("// shared implementation");
  await expect(specPage.getByText("Component · SystemVerilog", { exact: true })).toBeVisible();
});

test("wheel navigation pans, zooms, and retains a customized shortcut", async ({ page, stack }) => {
  await page.goto(stack.circuitUI);
  const canvas = page.getByTestId("circuit-canvas");
  await expect(canvas).toBeVisible();
  await canvas.hover();
  const before = await canvasViewport(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await canvasViewport(page)).y).toBeLessThan(before.y);
  expect(await canvasViewport(page)).toMatchObject({ zoom: before.zoom, x: before.x });
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await expect.poll(async () => (await canvasViewport(page)).zoom).toBeGreaterThan(before.zoom);

  await menu(page, "Edit", "Preferences");
  await page.getByRole("menuitem", { name: "Actions and shortcuts", exact: true }).click();
  await page.getByLabel("Zoom in mouse shortcut").selectOption("wheel-up");
  await expect(page.getByLabel("Pan up mouse shortcut")).toHaveValue("none");
  await expect(page.getByRole("status").filter({ hasText: "Zoom in now uses" })).toContainText("Saved");
  await page.reload();
  await expect(canvas).toBeVisible();
  await canvas.hover();
  const reloaded = await canvasViewport(page);
  await page.mouse.wheel(0, -120);
  await expect.poll(async () => (await canvasViewport(page)).zoom).toBeGreaterThan(reloaded.zoom);
});

test("@component-topology port popup editing applies to the Design and all local Component instances", async ({ page, stack }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const before = await stack.snapshot();
  const target = before.component_compositions[0].internal_design;
  await launch(page, stack, "design", target.entity_id);
  await circuitButton(page, "Add port to Design").click();
  await page.getByRole("dialog", { name: "Add port", exact: true }).getByRole("button", { name: "Add port", exact: true }).click();
  const boundary = circuitTerminal(page, "boundary:port");
  await circuitButton(page, "Fit circuit").click();
  await boundary.click();
  const editor = page.getByRole("dialog", { name: "Edit port", exact: true });
  await expect(editor.getByLabel("Name", { exact: true })).toBeFocused();
  const range = editor.getByLabel("Wire width or range");
  await range.selectText();
  await range.pressSequentially("15:0");
  await expect(range).toHaveValue("15:0");
  await range.press("Escape");
  await expect(editor).toBeHidden();
  await expect(boundary).toBeFocused();
  const label = page.getByRole("button", { name: "Edit port port", exact: true });
  await label.press("Enter");
  await expect(range).toHaveValue("1");
  await page.setViewportSize({ width: 1280, height: 720 });
  await menu(page, "View", "Zoom in");
  await label.press("Enter");
  await expect(editor).toBeInViewport({ ratio: 1 });
  const popupBounds = (await editor.boundingBox())!;
  const canvasBounds = (await page.getByTestId("circuit-canvas").boundingBox())!;
  expect(popupBounds.x).toBeGreaterThanOrEqual(canvasBounds.x);
  expect(popupBounds.y).toBeGreaterThanOrEqual(canvasBounds.y);
  expect(popupBounds.x + popupBounds.width).toBeLessThanOrEqual(canvasBounds.x + canvasBounds.width);
  expect(popupBounds.y + popupBounds.height).toBeLessThanOrEqual(canvasBounds.y + canvasBounds.height);
  await range.fill("15:0");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor).toBeHidden();
  await menu(page, "Edit", /Undo/);
  await label.press("Enter");
  await expect(range).toHaveValue("1");
  await editor.getByRole("button", { name: "Cancel", exact: true }).click();
  await menu(page, "Edit", /Redo/);
  await expect(page.getByRole("button", { name: /Edit port port \[15:0\]/ })).toBeVisible();

  await menu(page, "Components", "Add new component");
  await page.getByRole("dialog", { name: "Add new component", exact: true }).getByLabel("Name", { exact: true }).fill("Local Buffer");
  await addLocalPort(page, "input");
  await submitComponent(page).click();
  await expect(page.locator('.react-flow__node[data-id="local_buffer"]')).toHaveClass(/selected/);
  await circuitButton(page, "Place Instance").click();
  const catalog = instanceDialog(page);
  const picker = catalog.getByRole("combobox", { name: "Component", exact: true });
  await expect(picker).toBeFocused();
  await picker.selectOption({ label: "Local Buffer" });
  await expect(catalog.getByRole("region", { name: "Component ports" }).getByRole("listitem")).toContainText("input");
  await catalog.getByText("Instance options", { exact: true }).click();
  await catalog.getByLabel("Instance name (optional)").fill("buffer_copy");
  await catalog.getByRole("button", { name: /Place/ }).click();
  await circuitButton(page, "Fit circuit").click();
  await circuitTerminal(page, "local_buffer:input").click();
  await expect(editor).toContainText("every instance of Local Buffer");
  await editor.getByLabel("Name", { exact: true }).fill("data");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  for (const id of ["local_buffer", "buffer_copy"]) {
    await expect(page.locator(`.react-flow__node[data-id="${id}"]`).getByRole("button", { name: "Edit port data", exact: true })).toBeVisible();
  }
  await circuitTerminal(page, "leaf0:irq_in").click();
  await expect(editor).toBeHidden();
  await circuitButton(page, "Save to Spec").click();
  await approveSharedInterfaceChange(page);
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  const saved = await stack.snapshot();
  const parent = saved.components.find((item: any) => item.ref.entity_id === before.component_compositions[0].component.entity_id);
  expect(parent.ports).toContainEqual(expect.objectContaining({ name: "port", range: "15:0" }));
  const component = saved.components.find((item: any) => item.display_name === "Local Buffer");
  expect(component.ports).toContainEqual(expect.objectContaining({ name: "data", direction: "in" }));
  await page.reload();
  await expect(circuitTerminal(page, "buffer_copy:data")).toBeVisible();
  await expect(circuitTerminal(page, "boundary:port")).toBeVisible();
  await circuitTerminal(page, "buffer_copy:data").click();
  await expect(editor).toBeHidden();
});

test("@component-topology local Component creation saves empty and mixed-width definitions and instances", async ({ page, stack }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const before = await stack.snapshot();
  const target = before.component_compositions[0].internal_design;
  await launch(page, stack, "design", target.entity_id);
  await menu(page, "Components", "Add new component");
  const dialog = page.getByRole("dialog", { name: "Add new component", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("Local Probe");
  await expect(dialog.getByRole("group", { name: /^Port \d+$/ })).toHaveCount(0);
  const input = await addLocalPort(page, "input");
  const width = input.getByLabel("Wire width or range");
  await expect(width).toHaveValue("1");
  await width.fill("0");
  await submitComponent(page).click();
  await expect(dialog.getByRole("alert")).toContainText("Use 1 for a scalar port.");
  await expect(dialog.getByLabel("Name", { exact: true })).toHaveValue("Local Probe");
  await expect(width).toHaveValue("0");
  await width.fill("1");
  const output = await addLocalPort(page, "input", "output", "15:0");
  await submitComponent(page).click();
  await expect(dialog.getByRole("alert")).toContainText("A port with this name already exists.");
  await output.getByLabel("Port name").fill("result");
  await addLocalPort(page, "unused");
  await dialog.getByRole("button", { name: "Remove port 3" }).click();
  await submitComponent(page).click();
  await expect(dialog).toBeHidden();
  await expect(circuitTerminal(page, "local_probe:input")).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="local_probe"]')).toHaveClass(/selected/);
  await menu(page, "Components", "Add new component");
  await dialog.getByLabel("Name", { exact: true }).fill("Empty Block");
  await submitComponent(page).click();
  await expect(page.locator('.react-flow__node[data-id="empty_block"]')).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="empty_block"]')).toHaveClass(/selected/);
  await menu(page, "Edit", /Undo/);
  await expect(page.locator('.react-flow__node[data-id="empty_block"]')).toHaveCount(0);
  await menu(page, "Components", "Component catalog");
  const catalog = page.getByRole("dialog", { name: "Component catalog", exact: true });
  await expect(catalog.getByRole("option", { name: "Empty Block" })).toHaveCount(0);
  await expect(catalog.getByRole("button", { name: "Place Instance" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  await menu(page, "Edit", /Redo/);
  await expect(page.locator('.react-flow__node[data-id="empty_block"]')).toBeVisible();
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  const saved = await stack.snapshot();
  const components = saved.components.filter((item: any) => item.display_name === "Local Probe");
  expect(components).toHaveLength(1);
  expect(components[0].ports.map((port: any) => [port.name, port.direction, port.range])).toEqual([["input", "in", ""], ["result", "out", "15:0"]]);
  const design = saved.designs.find((item: any) => item.ref.entity_id === target.entity_id);
  expect(design.instances.filter((item: any) => item.component_vlnv === components[0].vlnv)).toEqual([expect.objectContaining({ name: "local_probe" })]);
  const empty = saved.components.find((item: any) => item.display_name === "Empty Block");
  expect(empty.ports).toEqual([]);
  expect(design.instances.some((item: any) => item.component_vlnv === empty.vlnv)).toBe(true);
  await page.reload();
  await expect(circuitTerminal(page, "local_probe:input")).toBeVisible();
  await expect(circuitTerminal(page, "local_probe:result")).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="empty_block"]')).toBeVisible();
  await placeInstance(page, "Empty Block", "empty_block_2");
  const emptyBlock = page.locator('.react-flow__node[data-id="empty_block_2"]');
  await expect(emptyBlock).toBeVisible();
  await expect(emptyBlock.locator(".react-flow__handle")).toHaveCount(0);
});

test("@component-topology connection rejection feedback works for literal ranges in both entry points", async ({ page, stack }) => {
  await page.goto(stack.circuitUI);
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  await menu(page, "Components", "Add new component");
  await page.getByLabel("Name", { exact: true }).fill("Probe");
  await addLocalPort(page, "input", "input", "16");
  await addLocalPort(page, "output", "output", "8");
  await submitComponent(page).click();
  await circuitButton(page, "Add port to Design").click();
  const dialog = page.getByRole("dialog", { name: "Add port", exact: true });
  await dialog.getByLabel("Wire width or range").fill("7:0");
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  await circuitButton(page, "Fit circuit").click();
  const boundary = circuitTerminal(page, "boundary:port");
  const sink = circuitTerminal(page, "probe:input");
  await boundary.dragTo(circuitTerminal(page, "probe:output"));
  const error = page.getByRole("alert").filter({ hasText: "Cannot connect ports" });
  await expect(error).toContainText("Boundary · port");
  await expect(error).toContainText("probe.output");
  await expect(error).toContainText("more than one driving port");
  await expect(error).not.toContainText(/net[_ ]1/);
  await circuitButton(page, "Dismiss connection error").click();
  await expect(error).toBeHidden();
  await boundary.dragTo(page.locator(".react-flow__pane"), { targetPosition: { x: 24, y: 24 } });
  await expect(error).toBeHidden();
  const rangePicker = page.getByRole("dialog", { name: "Connect port range", exact: true });
  await expect(rangePicker).toBeHidden();

  for (const input of ["drag", "keyboard"]) {
    if (input === "drag") {
      await boundary.dragTo(sink);
    } else {
      await boundary.press("Enter");
      await sink.press("Enter");
    }
    await expect(rangePicker).toContainText(/Boundary · port.*connects to 8 bits of probe\.input/i);
    await expect(page.getByRole("dialog", { name: "Edit port", exact: true })).toBeHidden();
    await expect(page.locator(".react-flow__edge")).toHaveCount(0);
    await expect(rangePicker.getByLabel("Destination start bit")).toHaveAttribute("max", "8");
    await expect(rangePicker.getByRole("button", { name: "Apply", exact: true })).toBeDisabled();
    await rangePicker.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(rangePicker).toBeHidden();
  }
  await boundary.click();
  const editor = page.getByRole("dialog", { name: "Edit port", exact: true });
  await editor.getByLabel("Wire width or range").fill("15:0");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await boundary.dragTo(sink);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await sink.click();
  await editor.getByLabel("Name", { exact: true }).fill("received");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(page.getByRole("button", { name: /Edit port received/ })).toBeVisible();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await boundary.click();
  await editor.getByLabel("Wire width or range").fill("7:0");
  await editor.getByRole("button", { name: "Apply", exact: true }).click();
  await expect(editor.getByRole("alert")).toContainText("different widths");
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
});

for (const disposition of ["clean", "cancel", "save"] as const) test(
  `@smoke handles an Assistant proposal with local draft disposition: ${disposition}`,
  async ({ page, stack }) => {
  const before = await sourceDesign(stack);
  const target = before.designs[0].ref.entity_id;
  const launched = await launch(page, stack, "design", target);
  expect(launched.source_binding.writable).toBe(true);
  if (disposition !== "clean") await localComponent(page, "Private Component");

  const url = `${stack.circuit}/api/circuit-designer/v1/documents/${encodeURIComponent(launched.document_id)}`;
  const projection = await (await fetch(url)).json();
  const revision = projection.revision;
  expect(revision).toBeTruthy();
  const delivery = () => fetch(`${url}/proposals`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      proposal_id: "assistant_boundary_proposal",
      document_id: launched.document_id,
      base_revision: revision,
      title: "Add ready output",
      summary: "Add a scalar ready output to the Design.",
      stage_on_delivery: true,
      batch: {
        request_id: "assistant_boundary_request",
        expected_revision: revision,
        operations: [{
          operation_id: "add_ready",
          type: "add_boundary_terminal",
          terminal: { id: "ready", label: "ready", direction: "output", width: 1, category: "port" },
        }],
      },
    }),
  });
  const submitted = await delivery();
  expect(submitted.status).toBe(201);
  expect(await submitted.json()).toMatchObject({ stage_on_delivery: true });

  if (disposition !== "clean") {
    await expect(page.locator(".notice")).toContainText("waiting for edit access and a clear draft");
    await expect(circuitTerminal(page, "boundary:ready")).toHaveCount(0);
    if (disposition === "save") {
      await circuitButton(page, "Save to Spec").click();
      await expect(page.locator(".notice")).toContainText("older Circuit revision");
      await expect(circuitTerminal(page, "boundary:ready")).toHaveCount(0);
      const current = await stack.snapshot();
      expect(current.components[0].display_name).toBe("Private Component");
      expect(current.designs[0].ports).toEqual([]);
      return;
    }
    await circuitButton(page, "Cancel changes").click();
  }
  await expect(page.locator(".notice")).toContainText("Proposal staged in a private draft");
  await expect(page.locator('[data-terminal-id="boundary:ready"]')).toBeVisible();
  const duplicate = await delivery();
  expect(duplicate.status).toBe(409);
  await expect(page.locator('[data-terminal-id="boundary:ready"]')).toHaveCount(1);
  expect((await stack.snapshot()).source_revision_hash).toBe(before.source_revision_hash);
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  await page.reload();
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  const reopened = await stack.snapshot();
  expect(reopened.source_revision_hash).not.toBe(before.source_revision_hash);
  expect(reopened.designs[0].ports).toEqual([expect.objectContaining({ name: "ready", direction: "out" })]);
});

test("@smoke saves an explicit Component definition lock and restores editing after unlock", async ({ page, stack }) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "definition_lock" });
  const initial = (await stack.commit([{ type: "create_entity", kind: "component", name: "Lockable" }], created)).snapshot;
  const componentId = initial.components[0].ref.entity_id;
  const launched = await launch(page, stack, "component", componentId);
  const lock = circuitButton(page, "Lock Component definition");
  const unlock = circuitButton(page, "Unlock Component definition");
  const port = circuitButton(page, "Add port");
  await expect(port).toBeEnabled();
  await lock.click();
  await expect(unlock).toBeEnabled();
  await expect(port).toBeDisabled();
  expect((await stack.snapshot()).source_revision_hash).toBe(initial.source_revision_hash);
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");

  await page.goto(launched.editor_url);
  await expect(unlock).toBeEnabled();
  await expect(port).toBeDisabled();
  await unlock.click();
  await expect(port).toBeEnabled();
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  await launch(page, stack, "component", componentId);
  await expect(lock).toBeEnabled();
  await expect(port).toBeEnabled();
});

test("@smoke stages independent Assistant proposals until save or reject", async ({ page, stack, request }) => {
  const doc = simpleDocumentFixture();
  doc.document_id = "independent_delivery";
  const api = `${stack.circuit}/api/circuit-designer/v1/documents`;
  expect((await request.post(api, { data: { request_id: "create_independent", document: doc } })).ok()).toBe(true);
  const url = `${api}/${doc.document_id}`;
  await page.goto(`${stack.circuitUI}/?document_id=${doc.document_id}`);
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
  const before = await (await request.get(url)).json();
  const deliver = async (id: string) => {
    expect((await request.post(`${url}/proposals`, {
      data: {
        proposal_id: id, document_id: doc.document_id, base_revision: before.revision,
        title: "Add ready port", summary: "Add the ready output.", stage_on_delivery: true,
        batch: {
          request_id: id, expected_revision: before.revision,
          operations: [{ operation_id: id, type: "add_boundary_terminal",
            terminal: { id: "ready", label: "ready", direction: "output", width: 1, category: "port" } }],
        },
      },
    })).ok()).toBe(true);
    await expect(circuitTerminal(page, "boundary:ready")).toBeVisible();
    expect(await (await request.get(url)).json()).toEqual(before);
  };

  await deliver("reject_ready");
  await circuitButton(page, "Cancel changes").click();
  await expect(circuitTerminal(page, "boundary:ready")).toHaveCount(0);
  expect((await (await request.get(`${url}/proposals`)).json()).proposals).toEqual([]);
  await page.reload();
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
  await expect(circuitTerminal(page, "boundary:ready")).toHaveCount(0);

  await deliver("save_ready");
  const download = page.waitForEvent("download");
  await circuitButton(page, "Save circuit").click();
  await download;
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
  const saved = await (await request.get(url)).json();
  expect(saved.document.design.boundary_terminals).toContainEqual(expect.objectContaining({ id: "ready" }));
  expect((await (await request.get(`${url}/proposals`)).json()).proposals).toEqual([]);
});

test("@smoke opens the hosted Spec Catalog from Circuit Designer", async ({ page, stack }) => {
  await stack.start("catalog");
  await page.goto(stack.circuitUI);
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  await page.getByRole("menuitem", { name: "Tools", exact: true }).click();
  const [catalog] = await Promise.all([
    page.context().waitForEvent("page"),
    page.getByRole("menuitem", { name: "Open Spec Catalog", exact: true }).click(),
  ]);
  await expect(catalog).toHaveURL(`${stack.catalog}/`);
  await expect(catalog.getByRole("heading", { name: "Spec Catalog", exact: true })).toBeVisible();
});

for (const theme of ["blueprint-slate", "obsidian"]) test(`@component-topology visible Circuit actions connect, inspect timing and save in ${theme}`, async ({ page, stack }, info) => {
  await page.goto(stack.circuitUI);
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  if (await page.locator(".cd-app").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /^Switch theme/ }).click();
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
  await expect(page.getByRole("button", { name: "Save circuit", exact: true })).toBeDisabled();
  await page.screenshot({ path: info.outputPath(`ux-start-${theme}.png`) });
  await circuitButton(page, "Add new component").click();
  await page.getByLabel("Name", { exact: true }).fill("Arithmetic unit");
  await addLocalPort(page, "input", "input", "16");
  await addLocalPort(page, "output", "output", "16");
  await submitComponent(page).click();
  await page.getByRole("button", { name: "Add port to Design", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Add port", exact: true });
  await expect(dialog.getByLabel("Wire width or range", { exact: true })).toHaveValue("1");
  await dialog.getByLabel("Name", { exact: true }).fill("data_in");
  await dialog.getByLabel("Wire width or range", { exact: true }).fill("8");
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  const portLabel = circuitTerminal(page, "boundary:data_in");
  await circuitButton(page, "Fit circuit").click();
  await portLabel.click();
  const popup = page.getByRole("dialog", { name: "Edit port", exact: true });
  const popupName = popup.getByLabel("Name", { exact: true });
  await expect(popupName).toBeFocused();
  const popupSurface = await popup.evaluate(element => getComputedStyle(element).backgroundColor);
  await expect(popupName).toHaveCSS("background-color", popupSurface);
  await popupName.press("Escape");
  await expect(portLabel).toBeFocused();
  await page.getByRole("button", { name: "Connect ports", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Connect ports", exact: true });
  await expect(dialog.getByLabel("LSB for A")).toHaveCount(0);
  await dialog.getByLabel("From port", { exact: true }).selectOption("boundary:data_in");
  await dialog.getByLabel("To port", { exact: true }).selectOption("arithmetic_unit:input");
  await expect(dialog.getByRole("button", { name: "Connect", exact: true })).toBeDisabled();
  await expect(dialog.getByRole("status", { name: "Connection guidance" })).toContainText("8 bits → 16 bits");
  await page.screenshot({ path: info.outputPath(`ux-width-guidance-${theme}.png`) });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await page.getByRole("button", { name: "Panels", exact: true }).click();
  const inspector = page.getByRole("region", { name: "Inspector", exact: true });
  await inspector.getByLabel("Wire width or range").fill("16");
  await inspector.getByRole("button", { name: "Apply", exact: true }).click();
  await page.getByRole("button", { name: "Connect ports", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Connect ports", exact: true });
  await dialog.getByLabel("From port", { exact: true }).selectOption("boundary:data_in");
  await dialog.getByLabel("To port", { exact: true }).selectOption("arithmetic_unit:input");
  await dialog.getByLabel("Net label", { exact: true }).fill("operand");
  await expect(dialog.getByRole("status", { name: "Connection mapping" })).toContainText("16 bits");
  await dialog.getByRole("button", { name: "Connect", exact: true }).click();
  await menu(page, "Timing", "Timing analysis");
  const timing = page.getByRole("region", { name: "Timing analysis", exact: true });
  await expect(timing).toContainText("arithmetic_unit.input");
  await expect(timing).toContainText("No cycle edges");
  await expect(page.locator(".cd-latency-label")).toHaveCount(0);
  await expect(timing.locator(".timing-path")).not.toContainText("instance:arithmetic_unit");
  await timing.getByRole("button", { name: /operand/ }).click();
  await expect(page.locator(".react-flow__edge")).toHaveClass(/selected/);
  await page.screenshot({ path: info.outputPath(`ux-timing-${theme}.png`) });
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  const sourcePort = (await portLabel.boundingBox())!;
  const sinkBlock = (await page.locator('.react-flow__node[data-id="arithmetic_unit"]').boundingBox())!;
  const canvasBox = (await page.getByTestId("circuit-canvas").boundingBox())!;
  await menu(page, "Timing", "Add cycle edge");
  await page.mouse.click((sourcePort.x + sourcePort.width + sinkBlock.x) / 2, canvasBox.y + 24);
  await expect(page.locator("[data-cycle-edge-id]")).toHaveCount(1);
  await menu(page, "Timing", "Timing analysis");
  await expect(timing.getByRole("button", { name: /operand/ })).toContainText("1 cycle");
  await expect(page.locator(".cd-latency-label")).toHaveText("+1 cycle");
  await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Unsaved changes");
  const draftControls = page.getByRole("group", { name: "Draft controls" });
  await expect(draftControls.getByRole("button")).toHaveText(["Cancel changes", "Save circuit"]);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Save circuit", exact: true }).click();
  const saved = JSON.parse(readFileSync((await (await downloading).path())!, "utf8"));
  expect(saved.design.nets[0]).toMatchObject({ label: "operand" });
  expect(saved.design.nets[0].endpoints.every((endpoint: any) => !endpoint.slice)).toBe(true);
  expect(saved.components[0].terminals.map((port: any) => port.width)).toEqual([16, 16]);
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    await expect(page.locator(".document-status")).toBeVisible();
    await expect(page.getByRole("button", { name: "Save circuit", exact: true })).toBeInViewport();
    await page.getByRole("button", { name: "Panels", exact: true }).click();
    await page.getByRole("tab", { name: "Ports", exact: true }).click();
    await expect(page.getByRole("region", { name: "Circuit ports", exact: true })).toContainText("data_in");
    await expect(page.getByRole("button", { name: /^Connect from / }).first()).toBeEnabled();
    await page.getByRole("button", { name: "Collapse sidebar", exact: true }).click();
    const geometry = await page.locator(".canvas-actions button").evaluateAll(buttons => buttons.map(button => button.getBoundingClientRect().height));
    expect(new Set(geometry)).toEqual(new Set([28]));
    expect((await page.locator(".canvas-actions").boundingBox())!.height).toBe(38);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
    await page.screenshot({ path: info.outputPath(`ux-saved-${theme}-${width}.png`) });
  }
  await menu(page, "Help", "About Circuit Designer");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Help", exact: true })).toBeFocused();
});

test("@component-topology Spec Editor launches expose direct actions for a Design and a blank Component", async ({ page: specPage, stack }, info) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "ux_launch" });
  await stack.commit([{ type: "create_entity", kind: "design", name: "Visible Design" }, { type: "create_entity", kind: "component", name: "Visible Component" }], created);
  await specPage.goto(`${stack.spec}/editor?owner_document_key=${encodeURIComponent(created.owner_document_key)}&edit_context_id=${encodeURIComponent(created.edit_access.context_id)}`);
  await expect(specPage.locator(".spec-paper")).toBeVisible();
  for (const name of ["Visible Design", "Visible Component"]) {
    const popup = specPage.waitForEvent("popup");
    await specPage.getByRole("menuitem", { name: "Circuit Designer", exact: true }).click();
    await specPage.getByRole("menu", { name: "Circuit Designer", exact: true }).getByRole("menuitem").filter({ hasText: name }).click();
    const page = await popup;
    await expect(page.getByTestId("circuit-canvas")).toBeVisible();
    const before = stack.archive(stack.path());
    if (name === "Visible Component") {
      await page.getByRole("button", { name: "Add Circuit", exact: true }).click();
      await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Unsaved Design");
      await expect(page.getByRole("button", { name: "Save to Spec", exact: true })).toBeEnabled();
    } else {
      await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
    }
    await expect(page.getByRole("button", { name: "Add new component", exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: "Add port to Design", exact: true })).toBeEnabled();
    await page.screenshot({ path: info.outputPath(`ux-spec-launch-${name.replaceAll(" ", "-")}.png`) });
    expect(stack.archive(stack.path())).toEqual(before);
    if (name === "Visible Component") {
      await page.getByRole("button", { name: "Cancel changes", exact: true }).click();
      expect(stack.archive(stack.path())).toEqual(before);
    }
    if (name === "Visible Component") await expect(page.getByRole("button", { name: "Add Circuit", exact: true })).toBeVisible();
    await page.close();
  }
});

for (const mode of ["ports", "instances", "empty"] as const) test(`@editing-fixes encloses ${mode} in a Design frame and adds ports without the Inspector`, async ({ page, stack, request }, testInfo) => {
  const documentId = `frame_${mode}_${Date.now()}`;
  const terminal = (id: string, direction: string, width = 16) => ({ id, label: id, direction, width, category: "port" });
  const document = {
    protocol_version: "circuit-designer.v1", document_id: documentId, label: "Frame check",
    components: [{ id: "adder", label: "16-bit modulo adder", origin: "local", editable: true, parameters: [], appearance: { renderer_key: "generic", properties: {} }, terminals: [terminal("a", "input"), terminal("b", "input"), terminal("y", "output")] }],
    design: { id: "top", label: "Frame check", nets: [],
      boundary_terminals: mode === "ports" ? [terminal("a", "input"), terminal("b", "input"), terminal("clk", "input", 1), terminal("enable", "input", 1), terminal("rst_n", "input", 1), terminal("y", "output")] : [],
      instances: mode === "instances" ? ["a1", "a2"].map(id => ({ id, label: id, component_id: "adder", parameter_values: {} })) : [],
    },
    layout: { grid_size: 20, direction: "RIGHT", instance_geometry: mode === "instances" ? { a1: { x: 80, y: 80, width: 180, height: 120 }, a2: { x: 80, y: 360, width: 180, height: 120 } } : {}, terminal_placements: {}, net_routes: {}, label_geometry: {} },
  };
  const api = `${stack.circuit}/api/circuit-designer/v1/documents`;
  expect((await request.post(api, { data: { request_id: documentId, document } })).ok()).toBe(true);
  await page.goto(`${stack.circuitUI}/?document_id=${documentId}`);
  const frame = page.getByTestId("circuit-design-frame");
  await expect(frame).toBeVisible();
  await frame.locator(".cd-design-frame__header").click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Add port…", exact: true })).toBeEnabled();
  await page.keyboard.press("Escape");
  if (await page.getByRole("button", { name: "Panels", exact: true }).getAttribute("aria-expanded") === "true") await page.getByRole("button", { name: "Panels", exact: true }).click();
  for (const appearance of ["initial", "alternate"]) {
    await page.getByRole("button", { name: "Fit circuit", exact: true }).click();
    await expect(frame).toBeInViewport({ ratio: .99 });
    await page.screenshot({ path: testInfo.outputPath(`frame-${mode}-${appearance}.png`) });
    if (appearance === "initial") await page.getByRole("button", { name: /^Switch theme/ }).click();
  }
  if (mode === "ports") {
    const bounds = (await frame.boundingBox())!;
    const a = (await page.locator('.react-flow__handle[data-terminal-id="boundary:a"]').boundingBox())!;
    const y = (await page.locator('.react-flow__handle[data-terminal-id="boundary:y"]').boundingBox())!;
    expect(Math.abs(a.x + a.width / 2 - bounds.x)).toBeLessThan(3);
    expect(Math.abs(y.x + y.width / 2 - bounds.x - bounds.width)).toBeLessThan(3);
    expect(await page.locator(".cd-node--boundary").first().evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
  }
  await frame.locator(".cd-design-frame__header").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add port…", exact: true }).click();
  let dialog = page.getByRole("dialog", { name: "Add port", exact: true });
  await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator('.react-flow__handle[data-terminal-id="boundary:port"]')).toHaveCount(0);
  await frame.locator(".cd-design-frame__header").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Add port…", exact: true }).click();
  dialog = page.getByRole("dialog", { name: "Add port", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill("result");
  await dialog.getByRole("combobox", { name: "Direction", exact: true }).selectOption("output");
  await dialog.getByLabel("Wire width or range", { exact: true }).fill("0");
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("positive whole number");
  await dialog.getByLabel("Wire width or range", { exact: true }).fill("16");
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  await expect(dialog).toBeHidden();
  const result = page.locator('.react-flow__handle[data-terminal-id="boundary:result"]');
  await expect(result).toBeVisible();
  const frameHeader = frame.locator(".cd-design-frame__header");
  await frameHeader.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Undo\b/ }).click();
  await expect(result).toHaveCount(0);
  await frameHeader.click({ button: "right" });
  await page.getByRole("menuitem", { name: /^Redo\b/ }).click();
  await expect(result).toBeVisible();
  if (mode === "empty") {
    await result.click({ button: "right" });
    await page.getByRole("menuitem", { name: "Placement", exact: true }).click();
    await page.getByRole("menuitem", { name: "Side", exact: true }).click();
    await page.getByRole("menuitemradio", { name: "South", exact: true }).click();
    await expect(result).toHaveClass(/react-flow__handle-top/);
    const bounds = (await frame.boundingBox())!, pin = (await result.boundingBox())!;
    expect(Math.abs(pin.y + pin.height / 2 - bounds.y - bounds.height)).toBeLessThan(3);
  }
  if (mode === "instances") {
    await page.locator('.react-flow__handle[data-terminal-id="a1:y"]').dragTo(result);
    await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  }
  await menu(page, "File", /^Save changes/);
  await expect(page.locator(".notice")).toContainText(/saved/i);
  const saved = await (await request.get(`${api}/${documentId}`)).json();
  expect(saved.document.design.boundary_terminals.at(-1)).toMatchObject({ label: "result", direction: "output", width: 16 });
  expect(saved.document.layout.instance_geometry).toEqual(document.layout.instance_geometry);
  await page.reload();
  await expect(frame).toBeVisible();
  await expect(result).toBeVisible();
  if (mode === "instances") {
    await expect(page.locator(".react-flow__edge")).toHaveCount(1);
    const label = (await page.locator('.react-flow__node[data-id="boundary:result"] .cd-node__port-label').boundingBox())!;
    const pin = (await result.boundingBox())!;
    expect(label.y + label.height).toBeLessThanOrEqual(pin.y + 1);
  }
  if (mode === "empty") {
    expect(saved.document.layout.terminal_placements["boundary:result"].side).toBe("NORTH");
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("button", { name: "Fit circuit", exact: true }).click();
    await expect(frame).toBeInViewport({ ratio: .99 });
  }
  if (mode === "ports") for (const format of ["SVG", "PNG"]) {
    const downloading = page.waitForEvent("download");
    await menu(page, "File", "Download");
    await page.getByRole("menuitem", { name: new RegExp(format) }).click();
    const downloaded = await downloading;
    const path = testInfo.outputPath(`frame.${format.toLowerCase()}`);
    await downloaded.saveAs(path);
    const bytes = readFileSync(path);
    if (format === "SVG") {
      expect(bytes.toString()).toContain('data-design-frame="top"');
      expect(bytes.toString()).toContain('data-terminal-id="boundary:result"');
      expect(bytes.toString()).not.toMatch(/<g data-boundary-id="[^"]+"><rect/);
    } else expect([...bytes.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
  }
  await page.screenshot({ path: testInfo.outputPath(`frame-${mode}-saved.png`) });
});

test("@component-topology opens exact Spec targets from the Circuit Designer menu and embedded previews without changing the Spec", async ({ page, stack }) => {
  stack.seedSample();
  await openSpec(page, stack);
  const snapshot = await stack.snapshot();
  const before = stack.archive(stack.path());
  const composite = snapshot.component_compositions[0];
  const leaf = snapshot.components.find((item: any) => !snapshot.component_compositions.some((mapping: any) => mapping.component.entity_id === item.ref.entity_id));
  const design = snapshot.entry_designs[0];
  const component = snapshot.components.find((item: any) => item.ref.entity_id === composite.component.entity_id);
  const targets = [design, component, leaf];
  for (const target of targets) {
    const ref = target.ref;
    const routes = ref.entity_id === component.ref.entity_id ? ["menu"] : ["menu", "preview"];
    for (const route of routes) {
      const launched = page.waitForEvent("popup");
      if (route === "menu") {
        await page.getByRole("menuitem", { name: "Circuit Designer", exact: true }).click();
        const name = target.display_name || target.vlnv.split(":")[2];
        const status = target === leaf ? "Read-only preview" : target === component ? "Open circuit topology" : "Edit Design";
        await page.getByRole("menu", { name: "Circuit Designer", exact: true }).getByRole("menuitem")
          .filter({ hasText: name }).filter({ hasText: status }).click();
      } else {
        const anchor = `${ref.entity_kind}-${ref.entity_id.replaceAll("_", "-")}`;
        const preview = page.locator(`#${anchor} .spec-topology-card`);
        await preview.getByRole("button", { name: "Options for circuit preview", exact: true }).click();
        await preview.page().getByRole("menu", { name: /^Options for / }).getByRole("menuitem", { name: "Open in Circuit Designer", exact: true }).click();
      }
      const circuit = await launched;
      await expect(circuit.getByTestId("circuit-canvas")).toBeVisible();
      const documentId = new URL(circuit.url()).searchParams.get("document_id");
      expect(documentId).toBeTruthy();
      const response = await fetch(`${stack.circuit}/api/circuit-designer/v1/documents/${documentId}/source-binding`);
      expect(response.ok).toBe(true);
      const binding = await response.json();
      expect(binding.source_entity).toEqual(ref);
      expect(binding.base_source_revision_hash).toBe(snapshot.source_revision_hash);
      expect(binding.source_owner_document_key).toBe(snapshot.owner_document_key);
      expect(binding.writable).toBe(target !== leaf);
      if (target === component) {
        expect(binding.editable_design_id).toBe(composite.internal_design.entity_id);
        await expect(circuit.getByTestId("circuit-design-frame")).toContainText(component.display_name || component.vlnv.split(":")[2]);
      }
      if (target === leaf) await expect(circuit.getByTestId("circuit-design-frame")).toHaveCount(0);
      if (target === leaf) {
        await expect(circuitButton(circuit, "Lock Component definition")).toBeEnabled();
      }
      expect((await stack.snapshot()).source_revision_hash).toBe(snapshot.source_revision_hash);
      expect(stack.archive(stack.path())).toEqual(before);
      await circuit.close();
    }
  }
});

test("@smoke saves Circuit topology to real Spec source and reopens both applications", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  const ref = snapshot.designs[0].ref;
  await launch(page, stack, "design", ref.entity_id);
  await localComponent(page, "Circuit child");
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  const saved = await stack.snapshot();
  expect(saved.source_revision_hash).not.toBe(snapshot.source_revision_hash);
  expect(saved.components).toHaveLength(1);
  expect(saved.designs[0].instances).toHaveLength(1);
  expect(Object.values(stack.archive(stack.path())).join("\n")).toContain("Circuit child");
  await stack.restart("spec");
  await stack.json("/documents/open", { path: stack.path() });
  expect((await stack.snapshot()).source_revision_hash).toBe(saved.source_revision_hash);
  await launch(page, stack, "design", ref.entity_id);
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
});

test("cancel discards a Circuit draft without changing the Spec", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  const source = stack.archive(stack.path());
  await localComponent(page, "Cancelled child");
  await menu(page, "File", "Cancel changes");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  expect(stack.archive(stack.path())).toEqual(source);
  expect((await stack.snapshot()).source_revision_hash).toBe(snapshot.source_revision_hash);
});

test("places an Instance port at the pointer and restores its position after reopening", async ({ page, stack }) => {
  let snapshot = await sourceDesign(stack);
  const design = snapshot.designs[0].ref;
  snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Port probe" }], snapshot)).snapshot;
  const component = snapshot.components.find((item: any) => item.display_name === "Port probe");
  snapshot = (await stack.commit([
    { type: "add_component_port", component: component.ref, port: { name: "probe", family: "wire", direction: "in" } },
    { type: "upsert_instance", design, instance: { name: "probe0", component_vlnv: component.vlnv } },
  ], snapshot)).snapshot;
  await launch(page, stack, "design", design.entity_id);
  await circuitButton(page, "Fit circuit").click();
  const node = page.locator('.react-flow__node[data-id="probe0"]');
  const port = circuitTerminal(page, "probe0:probe");
  const label = node.locator(".cd-node__port-label").filter({ hasText: "probe" });
  for (const target of [label, port]) {
    await target.press("Shift+F10");
    await expect(page.getByRole("menuitem", { name: "Move port" })).toBeEnabled();
    await page.keyboard.press("Escape");
  }
  await port.click({ button: "right" });
  await page.getByRole("menuitem", { name: "Move port" }).click();
  const bounds = (await node.boundingBox())!;
  const x = bounds.x + bounds.width * 0.7;
  await page.mouse.move(x, bounds.y + 2);
  await expect(page.locator(".cd-port-move-preview")).toBeVisible();
  await page.mouse.click(x, bounds.y + 2);
  await expect(port).toHaveClass(/react-flow__handle-top/);
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  await launch(page, stack, "design", design.entity_id);
  await expect(port).toHaveClass(/react-flow__handle-top/);
  const reopenedNode = (await node.boundingBox())!;
  const reopenedPort = (await port.boundingBox())!;
  expect((reopenedPort.x + reopenedPort.width / 2 - reopenedNode.x) / reopenedNode.width).toBeCloseTo(0.7, 1);
});

test("@component-topology replaces a deleted instance with another definition using the same name", async ({ page, stack }) => {
  let snapshot = await sourceDesign(stack);
  snapshot = (await stack.commit([
    { type: "create_entity", kind: "component", name: "Two input selector" },
    { type: "create_entity", kind: "component", name: "Four input selector" },
  ], snapshot)).snapshot;
  const first = snapshot.components.find((item: any) => item.display_name === "Two input selector");
  const replacement = snapshot.components.find((item: any) => item.display_name === "Four input selector");
  snapshot = (await stack.commit([{ type: "upsert_instance", design: snapshot.designs[0].ref,
    instance: { name: "u_read", component_vlnv: first.vlnv } }], snapshot)).snapshot;
  await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  await page.locator('.react-flow__node[data-id="u_read"]').click({ button: "right" });
  await expect(page.getByRole("menuitem", { name: "Delete Instance", exact: true })).toBeDisabled();
  await page.keyboard.press("Escape");
  await page.locator('.react-flow__node[data-id="u_read"]').press("Delete");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await page.locator('.react-flow__node[data-id="u_read"]').click({ button: "right" });
  await page.getByRole("menuitem", { name: "Delete Instance", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await placeInstance(page, "Four input selector", "u_read");
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  await expect(page.locator(".save-error")).toHaveCount(0);
  const saved = await stack.snapshot();
  expect(saved.designs[0].instances).toEqual([{ name: "u_read", component_vlnv: replacement.vlnv, parameter_values: [] }]);
  await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  await expect(page.locator('.react-flow__node[data-id="u_read"]')).toContainText("Four input selector");
});

test("@smoke confirmed takeover preserves the displaced draft and blocks its saves", async ({ page, context, stack }) => {
  const snapshot = await sourceDesign(stack);
  const launched = await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  const second = await context.newPage();
  await second.goto(launched.editor_url);
  await expect(second.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Ready");
  await localComponent(page, "First tab private child");
  const before = stack.archive(stack.path());
  await expect(second.getByRole("button", { name: "Take over editing", exact: true })).toBeVisible();
  await second.getByRole("button", { name: "Take over editing", exact: true }).click();
  await second.getByRole("dialog").getByRole("button", { name: "Cancel", exact: true }).click();
  expect(stack.archive(stack.path())).toEqual(before);
  await second.getByRole("button", { name: "Take over editing", exact: true }).click();
  await second.getByRole("dialog").getByRole("button", { name: "Take over editing", exact: true }).click();
  await expect(second.locator(".notice")).toContainText("Editing taken over");
  await expect(second.locator(".react-flow__node")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Discard preserved draft" })).toBeVisible();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  expect(stack.archive(stack.path())).toEqual(before);
  await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("menuitem", { name: /Undo/ })).toBeDisabled();
  await page.keyboard.press("Escape");
  const downloaded = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download Draft JSON", exact: true }).click();
  const file = await (await downloaded).path();
  expect(file).not.toBeNull();
  expect(JSON.parse(readFileSync(file!, "utf8")).components[0].label).toBe("First tab private child");
  await page.getByRole("button", { name: "Discard preserved draft" }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  await localComponent(second, "Second tab accepted child");
  await second.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(second.locator(".notice")).toContainText("Changes saved to the source");
  const saved = await stack.snapshot();
  expect(saved.components).toHaveLength(1);
  expect(saved.components[0].display_name).toBe("Second tab accepted child");
});

test("Cancel remains usable when a private draft lease has expired", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  const launched = await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  const before = stack.archive(stack.path());
  await localComponent(page, "Expired private child");
  const base = `${stack.circuit}/api/circuit-designer/v1/documents/${launched.document_id}`;
  const lease = (await (await fetch(`${base}/lock`)).json()).lease;
  // Shorten only the expiry prerequisite; Cancel is performed through the UI.
  expect((await fetch(`${base}/lock/${lease.lease_id}`, { method: "PUT",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ttl_seconds: 0.001 }) })).ok).toBe(true);
  await expect.poll(async () => (await (await fetch(`${base}/lock`)).json()).lease).toBeNull();
  await menu(page, "File", "Cancel changes");
  await expect(page.locator(".react-flow__node")).toHaveCount(0);
  expect(stack.archive(stack.path())).toEqual(before);
});

test("@component-topology a stale Circuit save cannot replace a later Spec edit or open a Component", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  await localComponent(page, "Stale child");
  await stack.commit([{ type: "create_entity", kind: "component", name: "later_source" }]);
  const saved = await stack.snapshot();
  const source = stack.archive(stack.path());
  await circuitButton(page, "Fit circuit").click();
  const instance = page.locator('.react-flow__node[data-id="stale_child"] .cd-node__title');
  await instance.dblclick();
  await circuitButton(page, "Save to Spec and open").click();
  await expect(page.locator(".notice")).toContainText("Review the save conflict");
  await expect(page.locator(".save-error")).toContainText("The Spec changed. Your draft is safe.");
  await expect(page.locator(".save-error")).toContainText("before exporting");
  await expect(circuitButton(page, "Back to parent")).toHaveCount(0);
  await expect(instance).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("save-rejected.png") });
  expect((await stack.snapshot()).source_revision_hash).toBe(saved.source_revision_hash);
  expect(stack.archive(stack.path())).toEqual(source);
  await expect(page.getByRole("button", { name: "Save to Spec", exact: true })).toBeDisabled();
  await page.getByRole("button", { name: "Open latest Spec", exact: true }).click();
  await page.getByRole("dialog", { name: "Open the latest Spec?", exact: true }).getByRole("button", { name: "Cancel", exact: true }).click();
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  await page.route("**/source/reload", route => route.abort("failed"), { times: 1 });
  await page.getByRole("button", { name: "Open latest Spec", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft and open latest", exact: true }).click();
  await expect(page.locator(".save-error")).toContainText("Could not open the latest Spec. Your draft is preserved");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download draft", exact: true }).click();
  const preserved = JSON.parse(readFileSync((await (await downloading).path())!, "utf8"));
  expect(preserved.design.instances).toHaveLength(1);
  expect(stack.archive(stack.path())).toEqual(source);
  await menu(page, "File", "Cancel changes");
  await expect(page.locator(".save-error")).toHaveCount(0);
});

for (const theme of ["blueprint-slate", "obsidian"]) {
  test(`@component-topology creates a blank Component internal Design with an empty first save in ${theme}`, async ({ page: specPage, stack }) => {
    const created = await stack.json("/documents/create", { path: stack.path(), document_id: "blank_source" });
    const snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Blank Component" }], created)).snapshot;
    const ref = snapshot.components[0].ref;
    await specPage.goto(`${stack.spec}/editor?owner_document_key=${encodeURIComponent(created.owner_document_key)}&edit_context_id=${encodeURIComponent(created.edit_access.context_id)}`);
    await expect(specPage.locator(".spec-paper")).toBeVisible();
    const opened = specPage.waitForEvent("popup");
    if (theme === "blueprint-slate") {
      await specPage.getByRole("menuitem", { name: "Circuit Designer", exact: true }).click();
      await specPage.getByRole("menu", { name: "Circuit Designer", exact: true }).getByRole("menuitem").filter({ hasText: "Blank Component" }).click();
    } else {
      const preview = specPage.locator(".spec-topology-card");
      await preview.getByRole("button", { name: "Options for circuit preview", exact: true }).click();
      await preview.page().getByRole("menu", { name: /^Options for / }).getByRole("menuitem", { name: "Open in Circuit Designer", exact: true }).click();
    }
    const page = await opened;
    await expect(page.getByTestId("circuit-canvas")).toBeVisible();
    if (await page.locator(".cd-app").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /^Switch theme/ }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Add Circuit", exact: true })).toBeEnabled();
    await page.keyboard.press("Escape");
    await page.getByRole("menuitem", { name: "Components", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Add new component", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    const before = stack.archive(stack.path());
    await page.getByRole("menuitem", { name: "Edit", exact: true }).focus();
    await page.keyboard.press("Enter");
    await page.getByRole("menuitem", { name: "Add Circuit", exact: true }).focus();
    if (theme === "obsidian") {
      await page.route("**/source/internal-design/prepare", async route => {
        await route.fetch();
        await route.abort("failed");
      }, { times: 1 });
    } else {
      await page.route("**/source/internal-design/prepare", route => route.fulfill({
        status: 200, contentType: "application/json", body: JSON.stringify({ accepted: false,
          source_revision_hash: snapshot.source_revision_hash,
          diagnostics: [{ severity: "error", code: "source_projection_failed", message: "Preparation rejected for this check." }] }),
      }), { times: 1 });
    }
    await page.keyboard.press("Enter");
    await expect(page.locator(".notice")).toContainText("Could not confirm Design preparation");
    await menu(page, "File", "Cancel changes");
    await expect(page.locator(".notice")).toContainText("Draft cancelled");
    expect(stack.archive(stack.path())).toEqual(before);
    await menu(page, "Edit", "Add Circuit");
    await expect(page.getByRole("button", { name: "Save to Spec", exact: true })).toBeEnabled();
    const saveBounds = await page.getByRole("button", { name: "Save to Spec", exact: true }).boundingBox();
    expect(saveBounds!.x + saveBounds!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
    await page.screenshot({ path: test.info().outputPath(`pending-design-${theme}.png`) });
    expect(stack.archive(stack.path())).toEqual(before);
    await menu(page, "File", "Cancel changes");
    await expect(page.locator(".notice")).toContainText("Draft cancelled");
    expect(stack.archive(stack.path())).toEqual(before);
    await menu(page, "Edit", "Add Circuit");
    await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
    await expect(page.locator(".notice")).toContainText("Changes saved to the source");
    const saved = await stack.snapshot();
    expect(saved.designs).toHaveLength(1);
    expect(saved.designs[0].instances).toHaveLength(0);
    expect(saved.entry_designs).toHaveLength(0);
    expect(saved.component_compositions[0].component).toEqual(ref);
    expect(saved.component_compositions[0].internal_design).toEqual(saved.designs[0].ref);
    await expect(specPage.locator(".spec-topology-card")).not.toContainText("Interface preview (read-only)");
    await page.reload();
    await page.getByRole("menuitem", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("menuitem", { name: "Add Circuit", exact: true })).toBeDisabled();
    await page.keyboard.press("Escape");
    await page.screenshot({ path: test.info().outputPath(`internal-design-${theme}.png`) });
  });
}

for (const choice of ["Save to narrative & continue", "Remove SV"]) {
  test(`@component-topology creates an internal Design with ${choice}, cancelled saving, ports, and source-safe retries`, async ({ page, stack }) => {
    const created = await stack.json("/documents/create", { path: stack.path(), document_id: "sv_source" });
    let snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "SV Component" }], created)).snapshot;
    const ref = snapshot.components[0].ref;
    snapshot = (await stack.json("/transactions", { expected_source_revision_hash: snapshot.source_revision_hash, validation_mode: "authoring", operations: [
      { type: "add_component_port", component: ref, port: { name: "a", family: "wire", direction: "in", range: "7:0" } },
      { type: "upsert_entity_section", parent: ref, section_type: "sv", type_version: 1, payload: { content: "assign retained_broken = ;" } },
    ] })).snapshot;
    await launch(page, stack, "component", ref.entity_id);
    await menu(page, "Edit", "Add Circuit");
    const before = stack.archive(stack.path());
    await page.getByRole("button", { name: "Panels", exact: true }).click();
    await page.getByRole("button", { name: "Add port to Design", exact: true }).click();
    await page.getByRole("dialog", { name: "Add port", exact: true }).getByRole("button", { name: "Add port", exact: true }).click();
    await page.setViewportSize({ width: 1280, height: 720 });
    if (choice === "Remove SV") await page.getByRole("button", { name: /^Switch theme/ }).click();
    await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
    await expect(page.getByRole("dialog", { name: "Save the internal Design" })).toBeVisible();
    await expect(page.getByRole("button", { name: choice, exact: true })).toBeInViewport();
    await page.screenshot({ path: test.info().outputPath(`sv-choice-${choice.replaceAll(" ", "-")}.png`) });
    await page.getByRole("button", { name: "Cancel saving", exact: true }).click();
    expect(stack.archive(stack.path())).toEqual(before);
    await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
    // Let the real save finish, then withhold its response to exercise receipt retry.
    let requestId: string | undefined;
    await page.route("**/source/commit", async route => {
      requestId = route.request().postDataJSON().batch.request_id;
      await route.fetch();
      await route.abort("failed");
    }, { times: 1 });
    await page.getByRole("button", { name: choice, exact: true }).click();
    await expect(page.locator(".save-error")).toContainText("Retry Save to Spec");
    const committed = stack.archive(stack.path());
    const retry = page.waitForRequest(request => request.url().endsWith("/source/commit"));
    await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
    expect((await retry).postDataJSON().batch.request_id).toBe(requestId);
    await expect(page.locator(".notice")).toContainText("Changes saved to the source");
    expect(stack.archive(stack.path())).toEqual(committed);
    const saved = await stack.snapshot();
    expect(saved.designs).toHaveLength(1);
    expect(saved.components[0].ports).toHaveLength(2);
    expect(saved.entity_sections).toHaveLength(0);
    await openSpec(page, stack);
    if (choice === "Save to narrative & continue") {
      await expect(page.getByText("Reference SystemVerilog", { exact: true })).toBeVisible();
      await expect(page.getByText("assign retained_broken = ;")).toBeVisible();
    }
  });
}

test("@component-topology a displaced internal Design draft can be discarded without releasing the successor's lease", async ({ page, context, stack }) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "pending_takeover" });
  const snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Pending Component" }], created)).snapshot;
  const launched = await launch(page, stack, "component", snapshot.components[0].ref.entity_id);
  const before = stack.archive(stack.path());
  await menu(page, "Edit", "Add Circuit");
  await expect(page.getByRole("button", { name: "Save to Spec", exact: true })).toBeEnabled();
  const second = await context.newPage();
  await second.goto(launched.editor_url);
  await second.getByRole("button", { name: "Take over editing", exact: true }).click();
  await second.getByRole("dialog").getByRole("button", { name: "Take over editing", exact: true }).click();
  await expect(second.locator(".notice")).toContainText("Editing taken over");
  const endpoint = `${stack.circuit}/api/circuit-designer/v1/documents/${launched.document_id}/lock`;
  const successor = (await (await fetch(endpoint)).json()).lease;
  await expect(page.locator(".notice")).toContainText("Editing permission was lost");
  await menu(page, "File", "Cancel changes");
  await expect(page.locator(".notice")).toContainText("Draft cancelled");
  expect((await (await fetch(endpoint)).json()).lease.lease_id).toBe(successor.lease_id);
  expect(stack.archive(stack.path())).toEqual(before);
  await menu(second, "Edit", "Add Circuit");
  await expect(second.getByRole("button", { name: "Save to Spec", exact: true })).toBeEnabled();
  await menu(second, "File", "Cancel changes");
  expect(stack.archive(stack.path())).toEqual(before);
});

test("standalone circuit roundtrip and malformed open preserve authoritative data", async ({ page, stack }) => {
  await page.goto(stack.circuitUI);
  await localComponent(page, "Portable child");
  const event = page.waitForEvent("download");
  await menu(page, "File", /Save changes/);
  const download = await event;
  const path = await download.path();
  expect(path).not.toBeNull();
  const saved = JSON.parse(readFileSync(path!, "utf8"));
  expect(saved.design.instances).toHaveLength(1);
  await menu(page, "File", /New circuit/);
  const chooser = page.waitForEvent("filechooser");
  await menu(page, "File", /Open circuit/);
  await (await chooser).setFiles(path!);
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
  const invalid = page.waitForEvent("filechooser");
  await menu(page, "File", /Open circuit/);
  await (await invalid).setFiles({ name: "bad.circuit.json", mimeType: "application/json", buffer: Buffer.from('{"invalid":true}') });
  await expect(page.locator(".notice")).toContainText("Could not open circuit file");
  await expect(page.locator(".react-flow__node")).toHaveCount(1);
});

test("dialogs trap focus and Escape returns focus to triggering menu", async ({ page, stack }) => {
  await page.goto(stack.circuitUI);
  await menu(page, "Help", "About Circuit Designer");
  const dialog = page.getByRole("dialog", { name: "About Circuit Designer" });
  await expect(dialog).toBeVisible();
  const closeButton = dialog.getByRole("button", { name: "Close" });
  await expect(closeButton).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  const trigger = page.locator("#circuit-help-menu-trigger");
  await expect(trigger).toBeFocused();
});

test("Circuit preferences stay in each browser and leave service defaults unchanged", async ({ page, browser, stack }) => {
  const snapshot = await sourceDesign(stack);
  const opened = await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  const defaultsBefore = await (await fetch(`${stack.circuit}/api/circuit-designer/v1/preferences`)).json();
  const otherContext = await browser.newContext();
  const other = await otherContext.newPage();
  try {
    await other.goto(opened.editor_url);
    await expect(other.getByTestId("circuit-canvas")).toBeVisible();
    const previous = await page.locator(".cd-app").getAttribute("data-theme");
    await expect(other.locator(".cd-app")).toHaveAttribute("data-theme", previous!);
    await page.getByRole("button", { name: /^Switch theme/ }).click();
    await expect(page.locator(".cd-app")).not.toHaveAttribute("data-theme", previous!);
    await expect(other.locator(".cd-app")).toHaveAttribute("data-theme", previous!);
    await expect.poll(() => page.evaluate(() => localStorage.getItem("spec2gds.circuit.preferences.v1"))).not.toBeNull();
    const chosen = await page.locator(".cd-app").getAttribute("data-theme");
    await page.reload();
    await expect(page.locator(".cd-app")).toHaveAttribute("data-theme", chosen!);
    const defaultsAfter = await (await fetch(`${stack.circuit}/api/circuit-designer/v1/preferences`)).json();
    expect(defaultsAfter).toEqual(defaultsBefore);
  } finally { await otherContext.close(); }
});


for (const theme of ["blueprint-slate", "obsidian"]) test(`compact desktop panels preserve canvas height, selection and title scale in ${theme}`, async ({ page, stack, request }, info) => {
  const document = simpleDocumentFixture();
  document.document_id = `compact_${theme}`;
  document.components[0].label = "16-bit modulo adder with a long Component display name";
  document.design.boundary_terminals = [{ id: "bidirectional", label: "bidirectional", direction: "inout", width: 16, category: "port" }];
  document.design.instances[0].label = "u_adder_first";
  document.design.instances[1].component_id = document.components[0].id;
  document.design.instances[1].label = "u_adder_second";
  document.components[0].terminals = Array.from({ length: 40 }, (_, i) => ({ id: i === 0 ? "data" : `port_${i}`, label: `data_${i}`, direction: "output", width: 16, category: "port" }));
  const api = `${stack.circuit}/api/circuit-designer/v1/documents`;
  expect((await request.post(api, { data: { request_id: document.document_id, document } })).ok()).toBe(true);
  await page.goto(`${stack.circuitUI}/?document_id=${document.document_id}`);
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
  if (await page.locator(".cd-app").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /^Switch theme/ }).click();
  const panels = page.getByRole("button", { name: "Panels", exact: true });
  const canvas = page.getByTestId("circuit-canvas");
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080]]) {
    await page.setViewportSize({ width, height });
    const closed = (await canvas.boundingBox())!;
    await panels.click();
    await page.getByRole("tab", { name: "Ports", exact: true }).click();
    const opened = (await canvas.boundingBox())!;
    expect(opened.y).toBe(closed.y);
    expect(opened.height).toBe(closed.height);
    expect(closed.width - opened.width).toBe(320);
    expect((await page.locator(".circuit-sidebar").boundingBox())!.width).toBe(320);
    expect((await page.locator(".topbar").boundingBox())!.height).toBe(40);
    expect((await page.locator(".notice").boundingBox())!.height).toBe(24);
    expect((await page.locator(".canvas-actions").boundingBox())!.height).toBe(38);
    expect((await page.getByRole("button", { name: "Collapse sidebar" }).boundingBox())!.height).toBe(24);
    const ports = page.getByRole("tabpanel", { name: "Ports", exact: true });
    const direction = ports.getByRole("button", { name: /^Select .*bidirectional/ }).locator("small").first();
    await expect(direction).toHaveText("inout");
    expect(await direction.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await ports.getByRole("button", { name: /^Select / }).last().click();
    await expect(page.locator('.react-flow__node[data-id="consumer_0"]')).toHaveClass(/selected/);
    const scroll = await ports.evaluate(element => ({ top: element.scrollTop, height: element.clientHeight, total: element.scrollHeight }));
    expect(scroll.total).toBeGreaterThan(scroll.height);
    expect(scroll.top).toBeGreaterThan(0);
    await page.getByRole("tab", { name: "Inspector", exact: true }).click();
    await expect(page.getByLabel("Instance name", { exact: true })).toHaveValue("u_adder_second");
    await page.getByRole("tab", { name: "Ports", exact: true }).click();
    expect(await ports.evaluate(element => element.scrollTop)).toBe(scroll.top);
    await page.screenshot({ path: info.outputPath(`compact-ports-${theme}-${width}.png`) });
    await expect(page.locator('.react-flow__node[data-id="consumer_0"]')).toHaveClass(/selected/);
    await page.getByRole("tab", { name: "Ports", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(page.getByRole("tab", { name: "Timing", exact: true })).toBeFocused();
    await expect(page.getByRole("tab", { name: "Timing", exact: true })).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(panels).toBeFocused();
    await expect(page.locator(".circuit-sidebar")).toBeHidden();
    await expect(page.getByRole("menuitem", { name: "Commands", exact: true })).toHaveCount(0);
    await page.screenshot({ path: info.outputPath(`compact-${theme}-${width}.png`) });
  }
  const titles = page.locator(".react-flow__node .cd-node__title");
  await expect(titles).toHaveCount(2);
  await expect(page.locator(".cd-node__eyebrow, .cd-node__instance-suffix")).toHaveCount(0);
  await expect(titles.first()).toHaveAttribute("title", /u_adder_first/);
  await titles.first().focus();
  await expect(page.locator(".cd-node__name-tooltip").first()).toBeVisible();
  await expect(page.locator(".cd-node__name-tooltip").first()).toContainText("u_adder_first");
  await page.screenshot({ path: info.outputPath(`name-focus-${theme}.png`) });
  for (let i = 0; i < 8; i++) {
    await menu(page, "View", "Zoom out");
    await expect.poll(async () => titles.first().evaluate(element => {
      const node = element.closest(".react-flow__node")!.getBoundingClientRect();
      const zoom = new DOMMatrix(getComputedStyle(document.querySelector(".react-flow__viewport")!).transform).a;
      const screen = parseFloat(getComputedStyle(element).fontSize) * zoom;
      return Math.abs(screen - Math.min(20, Math.max(12, node.width / 14))) < .05;
    })).toBe(true);
  }
  const sizes = await titles.evaluateAll(elements => elements.map(element => ({ visible: getComputedStyle(element).visibility, nodeHeight: element.closest(".react-flow__node")!.getBoundingClientRect().height })));
  for (const size of sizes) expect(size.visible).toBe(size.nodeHeight < 16 ? "hidden" : "visible");
  await expect(page.locator('.react-flow__node[data-id="producer_0"]')).toHaveAttribute("aria-label", /u_adder_first/);
  const saved = await (await request.get(`${api}/${document.document_id}`)).json();
  expect(saved.document.design).toEqual(document.design);
  expect(saved.document.layout).toEqual(document.layout);
});

test("@smoke @editing-fixes creates an FSM and its ports from a blank Component", async ({ page: specPage, stack }, info) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "blank_fsm" });
  await stack.commit([{ type: "create_entity", kind: "component", name: "FSM demo" }], created);
  await specPage.goto(`${stack.spec}/editor?owner_document_key=${encodeURIComponent(created.owner_document_key)}&edit_context_id=${encodeURIComponent(created.edit_access.context_id)}`);
  const opened = specPage.waitForEvent("popup");
  await menu(specPage, "Circuit Designer", /FSM demo/);
  const page = await opened;
  const button = (name: string) => circuitButton(page, name);
  await expect(button("Add FSM")).toBeEnabled();
  await page.screenshot({ path: info.outputPath("01-create-fsm.png") });
  const before = stack.archive(stack.path());
  await menu(page, "Edit", "Add FSM");
  const editor = page.getByRole("region", { name: "FSM editor" });
  const frame = editor.getByTestId("circuit-design-frame");
  const sidebar = page.getByRole("complementary", { name: "Circuit panels" });
  const ports = sidebar.getByRole("group", { name: "Ports", exact: true });
  const alert = page.getByRole("alert").filter({ hasText: "Your draft is still open" });
  const settings = () => sidebar.getByRole("tab", { name: "Settings" }).click();
  const field = (name: string) => sidebar.getByRole("combobox", { name, exact: true });
  const addPort = async (id: string, direction = "input", width = "1") => {
    const dialog = page.getByRole("dialog", { name: "Add port", exact: true });
    await dialog.getByLabel("Port ID").fill(id);
    await dialog.getByLabel("Direction").selectOption(direction);
    await dialog.getByLabel("Wire width", { exact: true }).fill(width);
    await dialog.getByRole("button", { name: "Add port", exact: true }).click();
  };
  await expect(editor).toBeVisible();
  await expect(frame).toContainText("FSM demo");
  await button("Save to Spec").click();
  await expect(alert).toContainText("Select a clock port.");
  await expect(alert).toContainText("Select a reset port.");
  await expect(alert).toContainText("Select a reset state.");
  await alert.getByRole("button", { name: "Select a clock port." }).click();
  await expect(field("Clock")).toBeFocused();
  expect(stack.archive(stack.path())).toEqual(before);
  await frame.locator(".cd-design-frame__header").click({ button: "right" });
  const context = page.getByRole("menu", { name: "Circuit context menu" });
  await expect(context.getByRole("menuitem", { name: "Add port…" })).toBeEnabled();
  await page.screenshot({ path: info.outputPath("02-fsm-context-menu.png") });
  await context.getByRole("menuitem", { name: "Add port…" }).click();
  await addPort("discarded_clk");
  await button("Add state").click();
  await button("Cancel changes").click();
  await expect(button("Add FSM")).toBeEnabled();
  expect(stack.archive(stack.path())).toEqual(before);

  await button("Add FSM").click();
  await expect(editor.getByRole("group", { name: /^State / })).toHaveCount(0);
  await expect(field("Clock").getByRole("option")).toHaveText(["Select port"]);
  await editor.press("Shift+F10");
  await context.getByRole("menuitem", { name: "Add port…" }).click();
  await addPort("clk");
  await frame.getByRole("button", { name: "Add port", exact: true }).click();
  await addPort("rst_n");
  await button("Add port to FSM").click();
  await addPort("status", "output", "2");
  await expect(frame.locator(".fsm-frame-port--input")).toHaveText(["clk", "rst_n"]);
  await expect(frame.locator(".fsm-frame-port--output")).toHaveText(["status · 2 bits"]);
  await ports.getByRole("button", { name: "Remove draft port status" }).click();
  await expect(sidebar.getByLabel("status", { exact: true })).toHaveCount(0);
  await editor.press("Control+z");
  await expect(sidebar.getByLabel("status", { exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("02-add-fsm-ports.png") });

  await button("Add state").click();
  await sidebar.getByLabel("State name", { exact: true }).fill("Idle");
  const idle = editor.getByRole("group", { name: "State Idle", exact: true });
  const position = () => idle.evaluate(node => (node as HTMLElement).style.transform);
  const initialPosition = await position();
  await editor.press("ArrowRight");
  await expect.poll(position).not.toBe(initialPosition);
  await editor.press("Control+z");
  await expect.poll(position).toBe(initialPosition);
  await menu(page, "Edit", "Set as reset state");
  await settings();
  await field("Clock").selectOption("clk");
  await field("Reset").selectOption("rst_n");
  await sidebar.getByLabel("status", { exact: true }).fill("0");
  await editor.press("Control+s");
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
  expect(stack.archive(stack.path())).not.toEqual(before);
  await expect(editor.getByRole("group", { name: "State Idle", exact: true })).toBeVisible();
  await page.screenshot({ path: info.outputPath("03-saved-fsm.png") });
  await page.reload();
  await expect(editor.getByRole("group", { name: "State Idle", exact: true })).toBeVisible();
  if (!await field("Clock").isVisible()) await settings();
  await expect(field("Clock")).toHaveValue("clk");
  await expect(field("Reset")).toHaveValue("rst_n");
  await expect(sidebar.getByLabel("status", { exact: true })).toHaveValue("0");
  await expect(frame.locator(".fsm-frame-port--output")).toHaveText(["status · 2 bits"]);
  await expect(frame.getByRole("button", { name: "Add port", exact: true })).toBeEnabled();

  await menu(page, "Edit", "Actions and shortcuts");
  await page.getByRole("button", { name: "Add port… keyboard shortcut" }).press("Alt+p");
  await button("Done").click();
  await expect(frame.getByRole("button", { name: "Add port", exact: true })).toBeEnabled();
  await editor.press("Alt+p");
  await addPort("enable");
  await editor.press("Control+s");
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
  await page.reload();
  await expect(frame.locator(".fsm-frame-port--input")).toHaveText(["clk", "rst_n", "enable"]);
});

test("creates, reopens, and generates RTL from a saved Mealy FSM", async ({ page, stack }) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "fsm_source" });
  const snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Handshake control" }], created)).snapshot;
  const ref = snapshot.components[0].ref;
  await stack.json("/transactions", { expected_source_revision_hash: snapshot.source_revision_hash, validation_mode: "authoring",
    operations: ["clk", "rst_n", "req", "ack"].map(name => ({ type: "add_component_port", component: ref,
      port: { name, family: "wire", direction: name === "ack" ? "out" : "in" } })) });
  await launch(page, stack, "component", ref.entity_id);
  await page.getByRole("button", { name: "Add FSM", exact: true }).click();
  await expect(page.getByRole("group", { name: "Draft controls" }).getByRole("button")).toHaveText(["Cancel changes", "Save to Spec"]);
  const editor = page.getByRole("region", { name: "FSM editor" });
  const sidebar = page.getByRole("complementary", { name: "Circuit panels" });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const field = (name: string) => sidebar.getByRole("combobox", { name, exact: true });
  const alert = page.getByRole("alert").filter({ hasText: "Your draft is still open" });
  const before = stack.archive(stack.path());
  await button("Save to Spec").click();
  await expect(alert).toContainText("Select a reset state.");
  await expect(alert).not.toContainText("validation error for Fsm");
  expect(stack.archive(stack.path())).toEqual(before);
  await button("Select a clock port.").click();
  await expect(field("Clock")).toBeFocused();
  await field("Clock").selectOption("clk");
  await expect(alert).toHaveCount(0);
  await field("Reset").selectOption("rst_n");
  await sidebar.getByLabel("ack", { exact: true }).fill("0");
  await button("Add state").click();
  await sidebar.getByLabel("State name", { exact: true }).fill("Wait");
  const wait = editor.getByRole("group", { name: "State Wait", exact: true });
  await expect(wait).toBeVisible();
  await editor.hover();
  const fsmViewport = await canvasViewport(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(async () => (await canvasViewport(page)).y).toBeLessThan(fsmViewport.y);
  expect((await canvasViewport(page)).zoom).toBe(fsmViewport.zoom);
  await menu(page, "Edit", "Set as reset state");
  await menu(page, "Edit", "Add state");
  await sidebar.getByLabel("State name", { exact: true }).fill("Done");
  const done = editor.getByRole("group", { name: "State Done", exact: true });
  await expect(done).toBeVisible();
  await field("Selected state").selectOption({ label: "Wait" });
  for (const [index, target] of ["Done", "Wait"].entries()) {
    if (index === 0) await button("Add transition").click();
    else {
      const connect = page.getByRole("menuitem", { name: "Connect", exact: true });
      await connect.focus();
      await page.keyboard.press("ArrowDown");
      await page.getByRole("menuitem", { name: "Add transition…", exact: true }).focus();
      await page.keyboard.press("Enter");
    }
    const dialog = page.getByRole("dialog", { name: "Add transition" });
    await expect(dialog.getByRole("combobox", { name: "Source state" }).locator("option:checked")).toHaveText("Wait");
    await dialog.getByRole("combobox", { name: "Target state" }).selectOption({ label: target });
    await dialog.getByRole("button", { name: "Add transition", exact: true }).press("Enter");
    await field("Input").selectOption("req");
    await sidebar.getByLabel("Value", { exact: true }).fill("1");
    await sidebar.getByLabel("Override ack", { exact: true }).fill("1");
  }
  await expect(editor.locator(".fsm-transition")).toHaveCount(2);
  for (const path of await editor.locator(".fsm-transition").all()) await expect(path).toBeVisible();
  await menu(page, "Connect", "Raise priority");
  await expect(field("Transition").locator("option:checked")).toHaveText("1. Wait");
  const position = (node: typeof done) => node.evaluate(element => (element as HTMLElement).style.transform);
  const from = await wait.locator(".react-flow__handle.source").boundingBox();
  const to = await done.locator(".react-flow__handle.target").boundingBox();
  expect(from && to).toBeTruthy();
  await page.mouse.move(from!.x + from!.width / 2, from!.y + from!.height / 2);
  await page.mouse.down();
  await page.mouse.move(to!.x + to!.width / 2, to!.y + to!.height / 2, { steps: 12 });
  await page.mouse.up();
  await sidebar.getByRole("checkbox", { name: "Else", exact: true }).check();
  await expect(editor.locator(".fsm-transition")).toHaveCount(3);
  await expect(wait.locator(".fsm-state")).toHaveCSS("border-radius", "50%");
  for (const path of await editor.locator(".fsm-transition .react-flow__edge-path").all()) {
    await expect(path).toHaveAttribute("d", / A /);
  }
  const original = await position(done);
  await menu(page, "Route", "Arrange all");
  await expect.poll(() => position(done)).not.toBe(original);
  await menu(page, "Edit", /Undo/);
  await expect.poll(() => position(done)).toBe(original);
  await menu(page, "Edit", /Redo/);
  await expect.poll(() => position(done)).not.toBe(original);
  await button("Fit FSM").click();
  const placed = [await position(wait), await position(done)];
  const screenshot = async (stage: string) => {
    for (const theme of ["blueprint-slate", "obsidian"]) {
      if (await page.locator(".cd-app").getAttribute("data-theme") !== theme) await page.getByRole("button", { name: /^Switch theme/ }).click();
      await expect(wait).toBeInViewport();
      await expect(done).toBeInViewport();
      await page.screenshot({ path: test.info().outputPath(`fsm-${stage}-${theme}.png`) });
    }
  };
  await screenshot("editing");
  await page.route("**/source/commit", async route => {
    const response = await route.fetch();
    expect(await response.json()).toMatchObject({ accepted: true });
    await route.abort();
  }, { times: 1 });
  await button("Save to Spec").click();
  await expect(alert).toContainText("save response could not be confirmed");
  await button("Save to Spec").click();
  await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
  await expect(wait).toBeVisible();
  await expect(done).toBeVisible();
  for (const path of await editor.locator(".fsm-transition").all()) await expect(path).toBeVisible();
  expect([await position(wait), await position(done)]).toEqual(placed);
  expect(stack.archive(stack.path())).not.toEqual(before);
  await screenshot("saved");
  await page.reload();
  await expect(wait).toBeVisible();
  await expect(done).toBeVisible();
  expect([await position(wait), await position(done)]).toEqual(placed);
  await sidebar.getByRole("tab", { name: "Inspector" }).click();
  await field("Selected state").selectOption({ label: "Wait" });
  await expect(field("Transition").getByRole("option")).toHaveText(["Select transition", "1. Wait", "2. Done", "3. Done (Else)"]);
  await button("Add state").click();
  await button("Cancel changes").click();
  await expect(field("Selected state").locator("option")).toHaveCount(3);
  await page.goto(`${stack.spec}/editor?owner_document_key=${encodeURIComponent(created.owner_document_key)}&edit_context_id=${encodeURIComponent(created.edit_access.context_id)}`);
  const component = page.locator(`[data-source-target-id="${ref.entity_id}"]`).first();
  await expect(component).toContainText("Component · FSM");
  await component.locator(":scope > .spec-section__header").getByRole("button", { name: /^Options for / }).click();
  await page.getByRole("menu").getByRole("menuitem", { name: "Generate RTL", exact: true }).click();
  await expect.poll(async () => (await stack.json("/documents/view")).activity.executions.some((item: any) => item.status === "succeeded")).toBe(true);
});

test("catalog-bridge: browses, imports from Circuit Designer palette and Place Instance, and displays Inspector provenance", async ({ page, stack }) => {
  await stack.start("catalog");
  try {
    const created = await stack.json("/documents/create", { path: stack.path(), document_id: "catalog_bridge_e2e", title: "Catalog Bridge" });
    const afterDesign = (await stack.commit([{ type: "create_entity", kind: "design", name: "Top" }], created)).snapshot;
    const designId = afterDesign.designs[0].ref.entity_id;

    await launch(page, stack, "design", designId);

    // 1. Import Multiply directly from idle Component catalog dialog.
    await menu(page, "Components", "Component catalog");
    const catalogDialog = page.getByRole("dialog", { name: "Component catalog", exact: true });
    await expect(catalogDialog).toBeVisible();
    await catalogDialog.getByRole("button", { name: "Import from Spec Catalog…", exact: true }).click();

    const importDialog = page.getByRole("dialog", { name: "Import from Spec Catalog", exact: true });
    await expect(importDialog).toBeVisible();
    await importDialog.getByRole("button", { name: /Multiply/ }).click();
    await expect(importDialog.getByRole("button", { name: "Import into Spec", exact: true })).toBeEnabled();
    await importDialog.getByRole("button", { name: "Import into Spec", exact: true }).click();

    // Returns to Component catalog with imported Multiply selected and provenance displayed.
    await expect(catalogDialog).toBeVisible();
    await expect(catalogDialog.getByLabel("Spec Catalog provenance")).toContainText("Functional Component");
    await expect(catalogDialog.getByLabel("Spec Catalog provenance")).toContainText("uArch Implementation");
    await page.keyboard.press("Escape");
    await expect(catalogDialog).toBeHidden();

    // 2. Clean-lease flow from Place Instance: import Shift and place it immediately.
    await circuitButton(page, "Place Instance").click();
    const placeDialog = instanceDialog(page);
    await expect(placeDialog).toBeVisible();
    await placeDialog.getByRole("button", { name: "Import from Spec Catalog…", exact: true }).click();

    await expect(importDialog).toBeVisible();
    await importDialog.getByRole("button", { name: /Shift/ }).click();
    await expect(importDialog.getByRole("button", { name: "Import into Spec", exact: true })).toBeEnabled();
    await importDialog.getByRole("button", { name: "Import into Spec", exact: true }).click();

    // Clean lease re-acquired, returned to Place Instance with Shift pre-selected.
    await expect(placeDialog).toBeVisible();
    await placeDialog.getByRole("button", { name: "Place Instance", exact: true }).click();
    await expect(page.locator(".react-flow__node")).toHaveCount(1);

    // 3. Unsaved-draft guard blocks importing while canvas edits are unsaved.
    await circuitButton(page, "Place Instance").click();
    await expect(placeDialog).toBeVisible();
    await placeDialog.getByRole("button", { name: "Import from Spec Catalog…", exact: true }).click();
    await expect(importDialog).toBeVisible();
    await expect(importDialog.getByRole("alert")).toContainText("Save to Spec or Cancel your unsaved draft");
    await expect(importDialog.getByRole("button", { name: "Import into Spec", exact: true })).toBeDisabled();
    await importDialog.getByRole("button", { name: "Cancel", exact: true }).click();
    await expect(placeDialog).toBeVisible();
    await placeDialog.getByRole("button", { name: "Cancel", exact: true }).click();

    // Select placed node, open Inspector via Panels, and verify compact Inspector provenance.
    if (await circuitButton(page, "Panels").getAttribute("aria-expanded") !== "true") {
      await circuitButton(page, "Panels").click();
    }
    await page.locator(".react-flow__node").first().click();
    const inspector = page.getByRole("region", { name: "Inspector" });
    await expect(inspector.getByLabel("Catalog provenance")).toContainText("Spec Catalog");
    await expect(inspector.getByLabel("Catalog provenance")).toContainText("Functional Component");

    // Save placement to Spec and confirm Spec catalog_origins and Design instances persist cleanly.
    await circuitButton(page, "Save to Spec").click();
    await expect(page.getByRole("status", { name: "Circuit save state" })).toHaveText("Saved");
    const afterSave = await stack.snapshot();
    expect(afterSave.catalog_origins.map((origin: any) => origin.functional_component_id).sort()).toEqual(["multiply", "shift"]);
    expect(afterSave.designs[0].instances).toHaveLength(1);
  } finally {
    await stack.stop("catalog");
  }
});

test("@component-topology multi-level hierarchy Back to parent preserves stack, reloads post-save updates, and surfaces parent reload fallback alerts", async ({ page, stack }) => {
  stack.seedSample();
  let source = await stack.json("/documents/open", { path: stack.path() });
  const composition = source.component_compositions[0];
  const composite = source.components.find((item: any) => item.ref.entity_id === composition.component.entity_id);
  const topId = "multi_level_top";
  source = (await stack.commit([
    { type: "create_entity", kind: "component", name: "Inner Leaf" },
  ], source)).snapshot;
  const innerLeaf = source.components.find((item: any) => item.display_name === "Inner Leaf");
  await stack.commit([
    { type: "create_entity", kind: "design", name: "Multi level top", entity_id: topId },
    {
      type: "upsert_instance",
      design: `design:${topId}`,
      instance: { name: "u_mid", component_vlnv: composite.vlnv },
    },
    {
      type: "upsert_instance",
      design: `design:${composition.internal_design.entity_id}`,
      instance: { name: "u_inner", component_vlnv: innerLeaf.vlnv },
    },
  ], source);

  const topLaunch = await launch(page, stack, "design", topId);
  const titles = page.locator(".cd-node__title");
  await expect(titles).toHaveText(["u_mid"]);

  // Level 0 -> Level 1 (Mid)
  await titles.filter({ hasText: "u_mid" }).dblclick();
  const back = circuitButton(page, "Back to parent");
  await expect(back).toBeVisible();
  await expect(titles).toContainText(["u_inner"]);

  // Level 1 -> Level 2 (Inner Leaf)
  await titles.filter({ hasText: "u_inner" }).dblclick();
  await expect(back).toBeVisible();
  await expect(circuitButton(page, "Add Circuit")).toBeVisible();

  // Create topology + port in Level 2 and Save & go back to Level 1
  await circuitButton(page, "Add Circuit").click();
  await circuitButton(page, "Add port to Design").click();
  const addPortDialog = page.getByRole("dialog", { name: "Add port", exact: true });
  await addPortDialog.getByLabel("Name", { exact: true }).fill("leaf_extra");
  await addPortDialog.getByRole("button", { name: "Add port", exact: true }).click();
  await back.click();
  const dirtyDialog = page.getByRole("dialog", { name: "Unsaved changes in child Design", exact: true });
  await expect(dirtyDialog).toBeVisible();
  await dirtyDialog.getByRole("button", { name: "Save & go back", exact: true }).click();
  await approveSharedInterfaceChange(page);

  // Returned to Level 1 (Mid): updated u_inner port is visible from post-save parent reload, and Back to parent remains available!
  await expect(circuitTerminal(page, "u_inner:leaf_extra")).toBeVisible();
  await expect(page.locator('.react-flow__node[data-id="u_inner"]')).toHaveClass(/selected/);
  await expect(back).toBeVisible();

  // Simulate parent reload conflict/error on Level 1 -> Level 0 return: fallback still returns to Top and surfaces alert!
  await page.route(`**/documents/${encodeURIComponent(topLaunch.document_id)}/source/reload`, (route) => route.fulfill({
    status: 423,
    contentType: "application/json",
    body: JSON.stringify({ code: "lock_conflict", message: "Cancel the active draft before reopening the latest source." }),
  }), { times: 1 });
  await back.click();
  await expect(titles).toHaveText(["u_mid"]);
  await expect(page.locator('.react-flow__node[data-id="u_mid"]')).toHaveClass(/selected/);
  await expect(back).toHaveCount(0);
  const warningBanner = page.getByRole("alert").filter({ hasText: "Parent navigation warning" });
  await expect(warningBanner).toContainText("Returned to parent Design, but could not refresh from Spec");
  await warningBanner.getByRole("button", { name: "Dismiss", exact: true }).click();
  await expect(warningBanner).toHaveCount(0);
});

test("saves and reopens a packed struct member connection", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  const design = snapshot.designs[0].ref;
  await stack.commit([{ type: "set_struct_catalogue", types: {
    packet_t: { name: "packet_t", parameters: ["WIDTH"], members: [{ name: "data", range: "WIDTH-1:0" }] },
  }, parameters: {} }]);
  await launch(page, stack, "design", design.entity_id);
  const panels = page.getByRole("button", { name: "Panels", exact: true });
  if (await panels.getAttribute("aria-expanded") === "false") await panels.click();
  const add = page.getByRole("button", { name: "Add port to Design", exact: true });
  await add.click();
  const port = page.getByRole("dialog", { name: "Add port", exact: true });
  await port.getByLabel("Name", { exact: true }).fill("request");
  await port.getByRole("combobox", { name: "Port type", exact: true }).selectOption("packet_t");
  await port.getByLabel("WIDTH", { exact: true }).fill("8");
  await port.getByRole("button", { name: "Add port", exact: true }).click();
  await add.click();
  await port.getByLabel("Name", { exact: true }).fill("data_out");
  await port.getByRole("combobox", { name: "Direction", exact: true }).selectOption("output");
  await port.getByLabel("Wire width or range", { exact: true }).fill("8");
  await port.getByRole("button", { name: "Add port", exact: true }).click();
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  await page.getByRole("button", { name: "Connect ports", exact: true }).click();
  const connect = page.getByRole("dialog", { name: "Connect ports", exact: true });
  await connect.getByRole("combobox", { name: "From port", exact: true }).selectOption("boundary:request_data");
  await connect.getByRole("combobox", { name: "To port", exact: true }).selectOption("boundary:data_out");
  await connect.getByLabel("Net label", { exact: true }).fill("extract_data");
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(connect).toBeHidden();
  await menu(page, "Edit", /^Undo\b/);
  expect((await stack.snapshot()).designs[0].connections).toHaveLength(0);
  await menu(page, "Edit", /^Redo\b/);
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  expect((await stack.snapshot()).designs[0].connections[0].external_ports).toEqual([
    expect.objectContaining({ port_name: "request", member_id: "data" }),
    expect.objectContaining({ port_name: "data_out", member_id: null }),
  ]);
  const xml = Object.values(stack.archive(stack.path())).join("\n");
  expect(xml).toContain('subPortRef="data"');
  await page.reload();
  await expect(page.getByTestId("circuit-canvas")).toBeVisible();
});

test("@circuit-reports explains unequal widths and connects equal widths or explicit slices", async ({ page, stack }) => {
  let snapshot = await sourceDesign(stack);
  snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Receiver" }], snapshot)).snapshot;
  const design = snapshot.designs[0].ref;
  const component = snapshot.components[0];
  await stack.commit([
    ...["din", "full"].map(name => ({
      type: "add_component_port", component: component.ref, port: { name, family: "wire", direction: "in", range: "15:0" },
    })),
    { type: "upsert_instance", design, instance: { name: "u_receiver", component_vlnv: component.vlnv } },
  ], snapshot);
  await launch(page, stack, "design", design.entity_id);
  await addTestBoundaryPort(page, "narrow", "8");
  await addTestBoundaryPort(page, "other", "8");
  await addTestBoundaryPort(page, "wide", "16");

  const pulse = (id: string) => page.locator(`[data-terminal-id="${id}"]`).press("Enter");
  await pulse("boundary:wide");
  await pulse("u_receiver:full");
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await circuitTerminal(page, "boundary:narrow").dragTo(circuitTerminal(page, "u_receiver:din"));
  const notice = page.locator(".notice");
  const dialog = page.getByRole("dialog", { name: "Connect port range" });
  const offset = dialog.getByLabel("Destination start bit");
  const apply = dialog.getByRole("button", { name: "Apply", exact: true });
  await expect(dialog).toHaveAttribute("data-pointer", /left|right|top|bottom/);
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
  await expect(apply).toBeDisabled();
  await offset.fill("9");
  await expect(dialog.getByRole("alert")).toContainText("0 to 8");
  await offset.fill("8");
  await expect(dialog.getByLabel("Connection preview")).toContainText("[15:8]");
  await apply.click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  await circuitTerminal(page, "boundary:other").dragTo(circuitTerminal(page, "u_receiver:din"));
  await offset.fill("4");
  await expect(dialog.getByRole("alert")).toContainText("overlap");
  await expect(apply).toBeDisabled();
  await offset.press("Escape");
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);
  await circuitTerminal(page, "boundary:other").dragTo(circuitTerminal(page, "u_receiver:din"));
  await offset.fill("0");
  await apply.click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(3);
  await page.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(notice).toContainText("Changes saved to the source");
  const specPage = await page.context().newPage();
  await openSpec(specPage, stack);
  const rows = specPage.getByRole("region", { name: "Ad-hoc connections" }).getByRole("row");
  await expect(rows.filter({ hasText: "u_receiver.full" })).toContainText("16 bits");
  await expect(rows.filter({ hasText: "u_receiver.din[15:8]" })).toContainText("8 bits");
  await expect(rows.filter({ hasText: "u_receiver.din[7:0]" })).toContainText("8 bits");
});


test("@smoke @circuit-reports explains a timing badge and selects every path on the net", async ({ page, stack }) => {
  seedRouteReport(stack);
  const snapshot = await stack.json("/documents/open", { path: stack.path() });
  await launch(page, stack, "design", snapshot.designs[0].ref.entity_id);
  const badges = page.getByRole("button", { name: "Backward path", exact: true });
  await expect(badges).toHaveCount(2);
  const badge = badges.first();
  await badge.press("Enter");
  const timing = page.getByRole("region", { name: "Timing analysis", exact: true });
  const paths = timing.getByRole("button", { name: /^net_1/ });
  await expect(timing).toContainText("each cycle edge between the two endpoints adds one annotated cycle");
  await expect(paths).toHaveCount(2);
  await expect(paths.first()).toBeFocused();
  await expect(paths.first()).toContainText("The destination is in an earlier annotated stage");
  await expect(paths.last()).toContainText("0 cycles");
  async function downloadSvg() {
    const downloaded = page.waitForEvent("download");
    await page.getByRole("menuitem", { name: "File", exact: true }).click();
    await page.getByRole("menuitem", { name: "Download", exact: true }).hover();
    await page.getByRole("menuitem", { name: /SVG/ }).click();
    return readFileSync((await (await downloaded).path())!, "utf8");
  }
  expect(await downloadSvg()).toContain(">Backward path</text>");
  await page.getByRole("menuitem", { name: "View", exact: true }).click();
  await page.getByRole("menuitemcheckbox", { name: /Show timing overlay/ }).click();
  await expect(badges).toHaveCount(0);
  expect(await downloadSvg()).not.toContain(">Backward path</text>");
});

test("@smoke @circuit-reports reopens a stale route and persists the recovered route on Save to Spec", async ({ page, stack }) => {
  seedRouteReport(stack, true);
  const original = readFileSync(stack.path());
  await openSpec(page, stack);
  await expect(page.getByRole("img", { name: "Circuit topology circuit diagram" })).toBeVisible();
  const before = await stack.snapshot();
  const design = before.designs[0].ref;
  const specPage = page;
  const childPage = await specPage.context().newPage();
  await launch(childPage, stack, "design", design.entity_id);
  await expect(childPage.locator(".react-flow__edge")).toHaveCount(2);
  expect(readFileSync(stack.path())).toEqual(original);

  const annotation = `annotations/circuit-layout/${design.entity_id}.json`;
  const savedBefore = JSON.parse(stack.archive(stack.path())[annotation]);
  await addTestBoundaryPort(childPage, "extra", "8");
  await childPage.getByRole("button", { name: "Save to Spec", exact: true }).click();
  await expect(childPage.locator(".notice")).toContainText("Changes saved to the source");
  const saved = JSON.parse(stack.archive(stack.path())[annotation]);
  expect(saved.net_routes.net_1.vertices.filter((vertex: any) => vertex.kind === "endpoint").map((vertex: any) => vertex.terminal_id)).toEqual(
    expect.arrayContaining(["instance:u_receiver/port:new_pin", "instance:u_forward/port:new_pin", "instance:u_driver/port:data"]),
  );
  expect(saved.net_routes.net_2).toEqual(savedBefore.net_routes.net_2);
  expect(saved.instance_geometry).toEqual(savedBefore.instance_geometry);
  expect((await stack.snapshot()).designs[0].connections).toEqual(before.designs[0].connections);

  await stack.restart("spec");
  await openSpec(specPage, stack);
  await expect(specPage.getByRole("img", { name: "Circuit topology circuit diagram" })).toBeVisible();
  await launch(childPage, stack, "design", design.entity_id);
  await expect(childPage.locator(".react-flow__edge")).toHaveCount(2);
});

async function addTestBoundaryPort(page: Page, name: string, width: string, direction = "input"): Promise<void> {
  await page.getByRole("button", { name: "Add port to Design", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Add port", exact: true });
  await dialog.getByLabel("Name", { exact: true }).fill(name);
  await dialog.getByRole("combobox", { name: "Direction", exact: true }).selectOption(direction);
  await dialog.getByLabel("Wire width or range", { exact: true }).fill(width);
  await dialog.getByRole("button", { name: "Add port", exact: true }).click();
}

function seedRouteReport(stack: Stack, stale = false): void {
  const script = join(root, "tests/ui-scenarios/e2e/seed_circuit_routes.py");
  const result = spawnSync(join(root, ".venv/bin/python"), [script, stack.path(), ...(stale ? ["--stale"] : [])], { env: stack.env, encoding: "utf8" });
  expect(result.status, result.stderr).toBe(0);
}


test("@component-topology @editing-fixes edits Component ports without creating a Design", async ({ page, stack }) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "interface_draft" });
  const snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Interface Component", entity_id: "interface_component" }], created)).snapshot;
  await launch(page, stack, "component", "interface_component");
  const canvas = page.getByTestId("circuit-canvas");
  const contextMenu = page.getByRole("menu", { name: "Circuit context menu" });
  const openCanvasMenu = () => canvas.click({ position: { x: 12, y: 12 }, button: "right" });
  await expect(page.getByRole("region", { name: "Component ports" })).toHaveCount(0);
  await openCanvasMenu();
  await expect(contextMenu.getByRole("menuitem", { name: "Add port…" })).toBeEnabled();
  await contextMenu.getByRole("menuitem", { name: "Add port…" }).click();
  const dialog = page.getByRole("dialog", { name: "Add port" });
  await dialog.getByLabel("Name", { exact: true }).fill("data_in");
  await dialog.getByRole("button", { name: "Add port" }).click();
  await expect(canvas).toContainText("data_in");
  const port = canvas.getByRole("button", { name: "Edit port data_in", exact: true });
  await port.press("Shift+F10");
  await contextMenu.getByRole("menuitem", { name: "Edit port…" }).click();
  const edit = page.getByRole("dialog", { name: "Edit port", exact: true });
  await edit.getByLabel("Name", { exact: true }).fill("renamed");
  await edit.getByRole("button", { name: "Update draft", exact: true }).click();
  await expect(canvas).toContainText("renamed");
  expect((await stack.snapshot()).source_revision_hash).toBe(snapshot.source_revision_hash);
  await circuitButton(page, "Cancel changes").click();
  await expect(canvas).not.toContainText("data_in");
  await openCanvasMenu();
  await contextMenu.getByRole("menuitem", { name: "Add port…" }).click();
  await dialog.getByLabel("Name", { exact: true }).fill("data_in");
  await dialog.getByRole("button", { name: "Add port" }).click();
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved");
  expect((await stack.snapshot()).designs).toHaveLength(0);
  await expect(canvas).toContainText("data_in");
});


test("@component-topology @editing-fixes exposes Component ports with an internal Design", async ({ page, stack }) => {
  const created = await stack.json("/documents/create", { path: stack.path(), document_id: "internal_interface" });
  let snapshot = (await stack.commit([{ type: "create_entity", kind: "component", name: "Interface Component", entity_id: "interface_component" }], created)).snapshot;
  const component = snapshot.components[0];
  snapshot = (await stack.commit([{ type: "add_component_port", component: component.ref,
    port: { name: "data_in", family: "wire", direction: "in" } }], snapshot)).snapshot;
  await launch(page, stack, "component", component.ref.entity_id);
  await circuitButton(page, "Add Circuit").click();
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved");
  const canvas = page.getByTestId("circuit-canvas");
  await expect(canvas).toContainText("data_in");
  await canvas.getByRole("button", { name: "Edit port data_in" }).click();
  const editor = page.getByRole("dialog", { name: "Edit port" });
  await editor.getByLabel("Name").fill("renamed");
  await editor.getByRole("button", { name: "Apply" }).click();
  await circuitButton(page, "Cancel changes").click();
  await expect(canvas).toContainText("data_in");
});

test("bus operations preview, undo, save, and reopen exact port ranges", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  const design = snapshot.designs[0].ref;
  await launch(page, stack, "design", design.entity_id);
  for (const [name, width] of [["a", "4"], ["b", "4"], ["pattern", "32"], ["bus", "8"], ["offset_bus", "7:4"]]) {
    await addTestBoundaryPort(page, name, width);
  }
  for (const [name, width] of [["packed_word", "16"], ["repeated_word", "64"], ["hi", "4"], ["lo", "4"]]) {
    await addTestBoundaryPort(page, name, width, "output");
  }

  async function openBus(name: string, values: Record<string, string>) {
    await menu(page, "Connect", name);
    const dialog = page.getByRole("dialog", { name, exact: true });
    for (const [field, port] of Object.entries(values)) {
      await dialog.getByRole("combobox", { name: field, exact: true }).selectOption(`boundary:${port}`);
    }
    return dialog;
  }

  const concatenate = await openBus("Concatenate", { "Source 1": "a", "Source 2": "b", Destination: "packed_word" });
  await expect(concatenate.getByRole("listitem").first()).toContainText(/packed_word\[7:4\] ← .*a\[3:0\]/);
  await concatenate.getByLabel("Destination offset 1").fill("2");
  await expect(concatenate.getByRole("alert")).toContainText("do not overlap");
  await concatenate.getByLabel("Destination offset 1").fill("12");
  await expect(concatenate.getByRole("listitem").first()).toContainText(/packed_word\[15:12\] ← .*a\[3:0\]/);
  await concatenate.getByRole("button", { name: "Apply" }).click();
  await menu(page, "Edit", /^Undo\b/);
  await expect(page.locator(".react-flow__edge")).toHaveCount(0);
  await menu(page, "Edit", /^Redo\b/);
  await expect(page.locator(".react-flow__edge")).toHaveCount(2);

  const replicate = await openBus("Replicate", { Source: "pattern" });
  await replicate.getByRole("combobox", { name: "Destination", exact: true }).selectOption("");
  await expect(replicate.getByText("Required destination width is 64 bits.")).toBeVisible();
  await expect(replicate.getByRole("status")).toContainText("Choose a destination port.");
  await expect(replicate.getByRole("button", { name: "Apply" })).toBeDisabled();
  await replicate.getByRole("combobox", { name: "Destination", exact: true }).selectOption("boundary:repeated_word");
  await replicate.getByLabel("Copies").fill("3");
  await expect(replicate.getByRole("alert")).toContainText("fill the destination bus");
  await expect(replicate.getByText("No receiving port has a compatible width.", { exact: false })).toBeVisible();
  await expect(replicate.getByRole("button", { name: "Apply" })).toBeDisabled();
  await replicate.getByLabel("Copies").fill("2");
  await expect(replicate.getByRole("listitem")).toHaveCount(2);
  await replicate.getByRole("button", { name: "Apply" }).click();

  const split = await openBus("Split", { Source: "bus", "Destination 1": "hi", "Destination 2": "lo" });
  await expect(split.getByRole("listitem").first()).toContainText(/hi\[3:0\] ← .*bus\[7:4\]/);
  await split.getByRole("button", { name: "Apply" }).click();
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  const connections = (await stack.snapshot()).designs[0].connections;
  expect(connections).toHaveLength(5);
  expect(connections.flatMap(connection => connection.external_ports)
    .filter(port => port.port_name === "packed_word").map(port => port.slice?.lsb).sort((a, b) => a - b)).toEqual([0, 12]);
  const replication = connections.find((connection: { external_ports: { port_name: string }[] }) =>
    connection.external_ports.some(port => port.port_name === "pattern"));
  expect(replication.external_ports.filter((port: { port_name: string }) => port.port_name === "repeated_word"))
    .toEqual([32, 0].map(lsb => expect.objectContaining({ slice: { lsb, width: 32 } })));
  await launch(page, stack, "design", design.entity_id);
  const reopened = await openBus("Split", { Source: "bus", "Destination 1": "hi", "Destination 2": "lo" });
  await expect(reopened.getByText("These ranges are already connected.")).toBeVisible();
  await expect(reopened.getByRole("combobox", { name: "Source", exact: true }).locator('option[value="boundary:offset_bus"]')).toHaveCount(0);
  await expect(reopened.getByRole("button", { name: "Apply" })).toBeDisabled();
});

test("Circuit Designer keeps the action row stable and saves named ranges and structured members", async ({ page, stack }) => {
  const snapshot = await sourceDesign(stack);
  const design = snapshot.designs[0].ref;
  await launch(page, stack, "design", design.entity_id);
  const row = page.locator('[aria-label="Circuit view controls"]');
  const add = row.getByRole("button", { name: "Add port to Design", exact: true });
  await expect(add).toBeEnabled();
  await add.click();
  const addPort = page.getByRole("dialog", { name: "Add port", exact: true });
  await expect(addPort).toHaveAttribute("data-pointer", /left|right|top|bottom/);
  await addPort.getByLabel("Name", { exact: true }).fill("data");
  await addPort.getByLabel("Wire width or range").fill("8");
  await addPort.getByRole("button", { name: "Add port", exact: true }).click();
  await addTestBoundaryPort(page, "sink", "4", "output");

  const portMenu = page.getByRole("menu", { name: "Circuit context menu" });
  const data = circuitTerminal(page, "boundary:data");
  async function openSplit() {
    await data.click({ button: "right" });
    await portMenu.getByRole("menuitem", { name: "Split…", exact: true }).click();
    return page.getByRole("dialog", { name: "Split port", exact: true });
  }
  const names = await openSplit();
  await names.getByLabel("Range ID").nth(0).fill("header");
  await names.getByLabel("Range ID").nth(1).fill("payload");
  await expect(names.getByLabel("Bit ranges")).toContainText("header [7:4]");
  await names.getByRole("button", { name: "Apply" }).click();
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");

  await launch(page, stack, "design", design.entity_id);
  await begin.click();
  await circuitButton(page, "Connect ports").click();
  const connect = page.getByRole("dialog", { name: "Connect ports", exact: true });
  await connect.getByLabel("From port").selectOption("boundary:data");
  await connect.getByLabel("To port").selectOption("boundary:sink");
  await connect.getByText("Advanced: connect selected bits").click();
  await connect.getByLabel("Named source range").selectOption("header");
  await connect.getByRole("button", { name: "Connect", exact: true }).click();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);

  await data.click({ button: "right" });
  await portMenu.getByRole("menuitem", { name: "Duplicate port", exact: true }).click();
  await expect(circuitTerminal(page, "boundary:data_copy")).toBeVisible();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);

  const convert = await openSplit();
  await convert.getByLabel("Split option").selectOption("structured");
  await expect(convert.getByText(/Connections to update/)).toBeVisible();
  await convert.getByRole("button", { name: "Apply" }).click();
  await circuitButton(page, "Save to Spec").click();
  await expect(page.locator(".notice")).toContainText("Changes saved to the source");
  const saved = (await stack.snapshot()).designs[0];
  expect(saved.connections).toHaveLength(1);
  expect(saved.connections[0].external_ports).toContainEqual(expect.objectContaining({ port_name: "data", member_id: "header" }));
  await launch(page, stack, "design", design.entity_id);
  await expect(circuitTerminal(page, "boundary:data_copy")).toBeVisible();
  await expect(page.locator(".react-flow__edge")).toHaveCount(1);
});
