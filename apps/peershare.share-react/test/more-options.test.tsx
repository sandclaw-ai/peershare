import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ServiceForm } from "../src/kit/services.js";
import { SharerPage } from "../src/kit/sharer-page.js";
import { TechnicalDetails } from "../src/kit/technical-details.js";
import type { Service } from "../src/views/model.js";

afterEach(() => {
  cleanup();
  localStorage.clear();
});

const service = (extra: Partial<Service> = {}): Service => ({
  id: "a",
  name: "Shop",
  kind: "bridged",
  target: "http://localhost:3000/",
  enabled: true,
  isDefault: true,
  health: "ok",
  warnings: [],
  ...extra,
});

describe("the first form is short", () => {
  it("shows name and address, and keeps the rest under More options", () => {
    render(<ServiceForm services={[]} onSubmit={() => {}} />);
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(screen.getByLabelText("Address")).toBeTruthy();
    const more = screen.getByRole("button", { name: /More options/ });
    expect(more.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("switch")).toBeNull();
    fireEvent.click(more);
    expect(more.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getAllByRole("switch").length).toBeGreaterThanOrEqual(4);
  });

  it("starts open when the service being edited already uses something in it", () => {
    const s = service({ patch: true });
    render(
      <ServiceForm services={[s]} self={s} initial={{ ...s, patch: true }} onSubmit={() => {}} />,
    );
    expect(screen.getByRole("button", { name: /More options/ }).getAttribute("aria-expanded")).toBe(
      "true",
    );
  });
});

describe("Fix logins and links is recommended, never turned on for the Sharer", () => {
  const open = () => {
    render(<ServiceForm services={[]} onSubmit={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: /More options/ }));
  };

  it("with one address: no recommendation, switch off", () => {
    open();
    expect(screen.queryByRole("note")).toBeNull();
    expect(
      screen.getByRole("switch", { name: /Fix logins and links/ }).getAttribute("aria-checked"),
    ).toBe("false");
  });

  it("with another address: recommends it, still off, and Turn it on is the Sharer's click", () => {
    open();
    fireEvent.change(screen.getByLabelText("Address"), {
      target: { value: "http://localhost:3000" },
    });
    fireEvent.change(screen.getByLabelText(/Other addresses of this app/), {
      target: { value: "http://auth.shop.localhost" },
    });
    const sw = screen.getByRole("switch", { name: /Fix logins and links/ });
    expect(screen.getByRole("note").textContent).toMatch(/Recommended for this app/);
    expect(sw.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    expect(sw.getAttribute("aria-checked")).toBe("true");
    expect(screen.queryByRole("note")).toBeNull();
  });
});

describe("the service card keeps the recommendation after the form is closed", () => {
  const page = (s: Service, onEdit = vi.fn()) =>
    render(<SharerPage name="Dirk" sharing services={[s]} guests={[]} onEdit={onEdit} />);

  it("shows it for an app with more addresses and the fix off; Turn it on edits only the patch", () => {
    const onEdit = vi.fn();
    page(service({ extraTargets: ["http://auth.shop.localhost"] }), onEdit);
    expect(screen.getByText(/Recommended: turn on/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
    expect(onEdit).toHaveBeenCalledWith(
      "a",
      expect.objectContaining({ patch: true, extraTargets: ["http://auth.shop.localhost"] }),
      "bridged",
    );
  });

  it("is gone with the fix on, and Not now keeps it away", () => {
    page(service({ extraTargets: ["http://auth.shop.localhost"], patch: true }));
    expect(screen.queryByText(/Recommended: turn on/)).toBeNull();
    cleanup();
    page(service({ extraTargets: ["http://auth.shop.localhost"] }));
    fireEvent.click(screen.getByRole("button", { name: "Not now" }));
    expect(screen.queryByText(/Recommended: turn on/)).toBeNull();
    cleanup();
    page(service({ extraTargets: ["http://auth.shop.localhost"] }));
    expect(screen.queryByText(/Recommended: turn on/)).toBeNull();
  });

  it("is not shown for an app with one address", () => {
    page(service());
    expect(screen.queryByText(/Recommended: turn on/)).toBeNull();
  });
});

describe("Technical details", () => {
  it("is closed until asked, says which it is, and a click does not flip a switch", () => {
    render(
      <ServiceForm
        services={[]}
        onSubmit={() => {}}
        initial={{ name: "", target: "", isDefault: true, patch: true }}
      />,
    );
    const sw = screen.getByRole("switch", { name: /Fix logins and links/ });
    const button = screen.getAllByRole("button", { name: /Technical details/ })[0] as HTMLElement;
    expect(button.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByText(/session's own service worker rewrites/)).toBeNull();
    fireEvent.click(button);
    expect(button.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByText(/session's own service worker rewrites/)).toBeTruthy();
    expect(sw.getAttribute("aria-checked")).toBe("true");
  });

  it("works on its own", () => {
    render(<TechnicalDetails>the details</TechnicalDetails>);
    expect(screen.queryByText("the details")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Technical details/ }));
    expect(screen.getByText("the details")).toBeTruthy();
  });
});
