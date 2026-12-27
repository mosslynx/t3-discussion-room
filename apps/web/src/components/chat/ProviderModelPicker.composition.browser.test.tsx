import type { ResolvedKeybindingsConfig } from "@t3tools/contracts/keybindings";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { useState } from "react";
import { createPortal } from "react-dom";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { OwnerWindowContext } from "../../lib/ownerWindow";
import { act, render } from "../../../test/render";
import { deriveProviderInstanceEntries } from "../../providerInstances";
import { PortalContainerContext } from "../ui/portal-container";
import { ProviderModelPicker } from "./ProviderModelPicker";

const instanceId = ProviderInstanceId.make("codex");

function Picker({ keybindings = [] }: { keybindings?: ResolvedKeybindingsConfig }) {
  const [model, setModel] = useState("original");
  return (
    <>
      <output aria-label="Selected model">{model}</output>
      <ProviderModelPicker
        environmentId={null}
        activeInstanceId={instanceId}
        model={model}
        lockedProvider={null}
        instanceEntries={deriveProviderInstanceEntries([
          {
            instanceId,
            driver: ProviderDriverKind.make("codex"),
            enabled: true,
            installed: true,
            version: null,
            status: "ready",
            auth: { status: "authenticated" },
            checkedAt: "2026-01-01T00:00:00.000Z",
            models: [],
            slashCommands: [],
            skills: [],
          },
        ])}
        keybindings={keybindings}
        modelOptionsByInstance={
          new Map([
            [
              instanceId,
              [
                { slug: "original", name: "Original model" },
                { slug: "target", name: "Target model" },
              ],
            ],
          ])
        }
        triggerAriaLabel="Choose model"
        onInstanceModelChange={(_, selected) => setModel(selected)}
      />
    </>
  );
}

it("keeps composition keys out of model selection and dismissal", async () => {
  await using screen = await render(<Picker />);
  await page.getByRole("button", { name: "Choose model" }).click();
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Target");
  await expect.element(page.getByRole("option", { name: /Target model/ })).toBeVisible();

  for (const nativeEvent of [{ isComposing: true }, { keyCode: 229 }]) {
    for (const key of ["Enter", "Escape"]) {
      const event = new KeyboardEvent("keydown", {
        key,
        ...nativeEvent,
        bubbles: true,
        cancelable: true,
      });
      await act(() => search.element().dispatchEvent(event));
      expect(event.defaultPrevented).toBe(false);
      await expect.element(search).toBeVisible();
      await expect
        .element(screen.getByRole("status", { name: "Selected model" }))
        .toHaveTextContent("original");
    }
  }

  await userEvent.keyboard("{Enter}");
  await expect.element(search).not.toBeInTheDocument();
  await expect
    .element(screen.getByRole("status", { name: "Selected model" }))
    .toHaveTextContent("target");
  await page.getByRole("button", { name: "Choose model" }).click();
  await expect.element(search).toBeVisible();
  await userEvent.keyboard("{Escape}");
  await expect.element(search).not.toBeInTheDocument();
});

it("locks background scroll on the owning pop-out window instead of the main window", async () => {
  const popout = window.open("about:blank", "", "popup,width=640,height=480");
  if (popout === null) throw new Error("expected pop-out window to open");
  using _popout = { [Symbol.dispose]: () => popout.close() };

  await using _screen = await render(
    createPortal(
      <OwnerWindowContext value={popout}>
        <PortalContainerContext value={popout.document.body}>
          <Picker />
        </PortalContainerContext>
      </OwnerWindowContext>,
      popout.document.body,
    ),
  );

  const trigger = popout.document.querySelector<HTMLButtonElement>(
    'button[aria-label="Choose model"]',
  );
  if (trigger === null) throw new Error("expected model picker trigger in pop-out");
  await act(() => trigger.click());
  const pickerContent = await vi.waitFor(() => {
    const node = popout.document.querySelector<HTMLElement>("[data-model-picker-content]");
    expect(node).not.toBeNull();
    return node!;
  });

  const PopoutWheelEvent = (popout as typeof window).WheelEvent;
  const wheel = (target: EventTarget, Wheel: typeof WheelEvent = PopoutWheelEvent) => {
    const event = new Wheel("wheel", { bubbles: true, cancelable: true, deltaY: 120 });
    target.dispatchEvent(event);
    return event.defaultPrevented;
  };

  expect(wheel(popout.document.body)).toBe(true);
  expect(popout.document.body.style.overflow).toBe("hidden");
  expect(wheel(pickerContent)).toBe(false);
  expect(wheel(document.body, WheelEvent)).toBe(false);
  expect(document.body.style.overflow).not.toBe("hidden");

  await act(() => trigger.click());
  await vi.waitFor(() =>
    expect(popout.document.querySelector("[data-model-picker-content]")).toBeNull(),
  );
  expect(wheel(popout.document.body)).toBe(false);
  expect(popout.document.body.style.overflow).toBe("");
});

it("toggleOnSelect toggles models on plain click/Enter and keeps ArrowRight non-destructive", async () => {
  function MultiTogglePicker() {
    const [selected, setSelected] = useState<ReadonlyArray<string>>(["original"]);
    const [activeIndex, setActiveIndex] = useState(0);
    const activeModel = selected[activeIndex] ?? "";
    const toggle = (_id: ProviderInstanceId, model: string) => {
      setSelected((current) => {
        const next = current.includes(model)
          ? current.filter((item) => item !== model)
          : [...current, model];
        setActiveIndex(Math.max(0, next.length - 1));
        return next;
      });
    };
    const choose = (_id: ProviderInstanceId, model: string) => {
      const idx = selected.indexOf(model);
      if (idx === -1) toggle(_id, model);
      else setActiveIndex(idx);
    };
    return (
      <>
        <output aria-label="Selected models">{selected.join(",")}</output>
        <output aria-label="Active model">{activeModel}</output>
        <ProviderModelPicker
          environmentId={null}
          activeInstanceId={instanceId}
          model={activeModel}
          selectedModels={selected.map((model) => ({ instanceId, model }))}
          onToggleModel={toggle}
          toggleOnSelect
          lockedProvider={null}
          instanceEntries={deriveProviderInstanceEntries([
            {
              instanceId,
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
              installed: true,
              version: null,
              status: "ready",
              auth: { status: "authenticated" },
              checkedAt: "2026-01-01T00:00:00.000Z",
              models: [],
              slashCommands: [],
              skills: [],
            },
          ])}
          modelOptionsByInstance={
            new Map([
              [
                instanceId,
                [
                  { slug: "original", name: "Original model" },
                  { slug: "target", name: "Target model" },
                ],
              ],
            ])
          }
          triggerAriaLabel="Choose models"
          popupSide="bottom"
          onInstanceModelChange={choose}
          effortColumn={
            <div data-model-picker-effort-levels>
              <button type="button" data-model-picker-effort-option="true">
                High
              </button>
            </div>
          }
        />
      </>
    );
  }

  await page.viewport(1024, 768);
  await using screen = await render(<MultiTogglePicker />);
  await page.getByRole("button", { name: "Choose models" }).click();
  const originalOption = page.getByRole("option", { name: /Original model/ });
  const targetOption = page.getByRole("option", { name: /Target model/ });
  await expect.element(originalOption).toBeVisible();

  // Clicking the sole selected model unselects it while keeping the popup open.
  await userEvent.click(originalOption);
  await expect
    .element(screen.getByRole("status", { name: "Selected models" }))
    .toHaveTextContent("");
  await expect.element(originalOption).toBeVisible();

  // Clicking two models selects both, and clicking either again removes it.
  await userEvent.click(originalOption);
  await userEvent.click(targetOption);
  await expect
    .element(screen.getByRole("status", { name: "Selected models" }))
    .toHaveTextContent("original,target");
  await expect
    .element(screen.getByRole("status", { name: "Active model" }))
    .toHaveTextContent("target");

  // ArrowRight on an already-selected non-active model activates it for effort without unchecking.
  const search = page.getByPlaceholder("Search models...");
  await search.fill("Original");
  await expect.element(originalOption).toHaveAttribute("data-highlighted", "");
  await userEvent.keyboard("{ArrowRight}");
  await expect
    .element(screen.getByRole("status", { name: "Selected models" }))
    .toHaveTextContent("original,target");
  await expect
    .element(screen.getByRole("status", { name: "Active model" }))
    .toHaveTextContent("original");

  // Plain click and Enter both remove selected models cleanly while keeping the popup open.
  await userEvent.click(originalOption);
  await expect
    .element(screen.getByRole("status", { name: "Selected models" }))
    .toHaveTextContent("target");
  await search.fill("Target");
  await expect.element(targetOption).toHaveAttribute("data-highlighted", "");
  await userEvent.keyboard("{Enter}");
  await expect
    .element(screen.getByRole("status", { name: "Selected models" }))
    .toHaveTextContent("");
  await expect.element(targetOption).toBeVisible();
});
