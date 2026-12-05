import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostRequestsCard } from "../src/kit/host-requests.js";
import { MissingHosts } from "../src/kit/missing-hosts.js";

afterEach(cleanup);

const request = (over = {}) => ({
  id: "r1",
  guestName: "Guest r1vk1A",
  serviceName: "Shop",
  target: "http://localhost:8080",
  patchOn: false,
  ...over,
});

describe("HostRequestsCard (the Sharer's side)", () => {
  it("shows nothing when nobody asks", () => {
    const { container } = render(<HostRequestsCard requests={[]} />);
    expect(container.textContent).toBe("");
  });

  it("says who asks, for what, and what allowing means: for everyone, like a listed address", () => {
    render(<HostRequestsCard requests={[request()]} />);
    expect(screen.getByText(/Guest r1vk1A asks you to also share an address of Shop/)).toBeTruthy();
    expect(screen.getByText("http://localhost:8080")).toBeTruthy();
    expect(screen.getByText(/everyone you invited to Shop/)).toBeTruthy();
  });

  it("contacts nothing by itself: looking is the Sharer's own click", () => {
    const onCheck = vi.fn();
    render(<HostRequestsCard requests={[request()]} onCheck={onCheck} />);
    expect(onCheck).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /Check what's there/ }));
    expect(onCheck).toHaveBeenCalledWith("r1");
  });

  it("shows what the look found, and that it is looking", () => {
    const { rerender } = render(
      <HostRequestsCard requests={[request({ check: { state: "checking" } })]} />,
    );
    expect(screen.getByText("Looking…")).toBeTruthy();
    rerender(
      <HostRequestsCard
        requests={[
          request({ check: { state: "done", answers: true, status: 200, title: "Admin", ms: 12 } }),
        ]}
      />,
    );
    expect(screen.getByText(/Answers with HTTP 200/)).toBeTruthy();
    rerender(
      <HostRequestsCard
        requests={[request({ check: { state: "done", answers: false, ms: 5 } })]}
      />,
    );
    expect(screen.getByText("Does not answer HTTP.")).toBeTruthy();
  });

  it("carries the whole URL patch switch and its words, and sends the Sharer's choice with Allow", () => {
    const onAllow = vi.fn();
    render(<HostRequestsCard requests={[request()]} onAllow={onAllow} />);
    // The full text, as in the service dialog.
    expect(screen.getByText("Fix logins and links")).toBeTruthy();
    // The exact text is under "Technical details", closed until asked for.
    expect(screen.queryByText(/runs with the page's own rights/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Technical details/ }));
    expect(screen.getByText(/runs with the page's own rights/)).toBeTruthy();
    const toggle = screen.getByRole("switch");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onAllow).toHaveBeenLastCalledWith("r1", false);
    fireEvent.click(toggle);
    fireEvent.click(screen.getByRole("button", { name: "Allow" }));
    expect(onAllow).toHaveBeenLastCalledWith("r1", true);
  });

  it("starts the switch from what the service has, and Deny asks nothing more", () => {
    const onDeny = vi.fn();
    render(<HostRequestsCard requests={[request({ patchOn: true })]} onDeny={onDeny} />);
    expect(screen.getByRole("switch").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Deny" }));
    expect(onDeny).toHaveBeenCalledWith("r1");
  });
});

describe("MissingHosts (the receiver's side)", () => {
  it("offers to ask for an address the page could not reach, and not for one already shared", () => {
    const onAsk = vi.fn();
    render(
      <MissingHosts
        sharerName="Dirk"
        detected={["http://localhost:8080", "http://shop.x.localhost"]}
        shared={["http://shop.x.localhost"]}
        requests={[]}
        onAsk={onAsk}
      />,
    );
    expect(screen.getByText(/This page tried to reach/)).toBeTruthy();
    expect(screen.getAllByRole("button", { name: /Ask Dirk to share it/ })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Ask Dirk to share it/ }));
    expect(onAsk).toHaveBeenCalledWith("http://localhost:8080");
  });

  it("does not offer a shared host under another scheme or an explicit default port", () => {
    render(
      <MissingHosts
        sharerName="Dirk"
        detected={[
          "https://shop.x.localhost:80",
          "http://shop.x.localhost:80",
          "http://shop.x.localhost:8080",
        ]}
        shared={["http://shop.x.localhost"]}
        requests={[]}
        onAsk={() => {}}
      />,
    );
    // Only the other port is a different address.
    expect(screen.getAllByRole("button", { name: /Ask Dirk to share it/ })).toHaveLength(1);
    expect(screen.getByText("shop.x.localhost:8080")).toBeTruthy();
  });

  it("tells the Guest where the request stands, and only that", () => {
    const { rerender } = render(
      <MissingHosts
        sharerName="Dirk"
        detected={["http://localhost:8080"]}
        requests={[{ serviceId: "s", target: "http://localhost:8080", status: "pending", at: 1 }]}
        onAsk={() => {}}
      />,
    );
    expect(screen.getByText(/Waiting for their answer/)).toBeTruthy();
    // No suggestion for what was asked already.
    expect(screen.queryByRole("button", { name: /Ask Dirk to share it/ })).toBeNull();
    rerender(
      <MissingHosts
        sharerName="Dirk"
        detected={[]}
        requests={[{ serviceId: "s", target: "http://localhost:8080", status: "allowed", at: 1 }]}
        onAsk={() => {}}
      />,
    );
    expect(screen.getByText(/Dirk shared localhost:8080/)).toBeTruthy();
    rerender(
      <MissingHosts
        sharerName="Dirk"
        detected={[]}
        requests={[{ serviceId: "s", target: "http://localhost:8080", status: "denied", at: 1 }]}
        onAsk={() => {}}
      />,
    );
    expect(screen.getByText(/Dirk declined to share localhost:8080/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
    expect(screen.queryByText(/declined/)).toBeNull();
  });

  it("takes an address typed by the Guest: an http(s) one, as host and port", () => {
    const onAsk = vi.fn();
    render(<MissingHosts sharerName="Dirk" detected={[]} requests={[]} onAsk={onAsk} />);
    fireEvent.click(screen.getByRole("button", { name: /Something missing/ }));
    const ask = screen.getByRole("button", { name: /Ask Dirk to share it/ });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Address to ask for"), {
      target: { value: "localhost:8080" },
    });
    expect((ask as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Address to ask for"), {
      target: { value: "http://localhost:8080/api/x?y=1" },
    });
    fireEvent.click(ask);
    expect(onAsk).toHaveBeenCalledWith("http://localhost:8080");
  });

  it("is absent where it cannot ask", () => {
    const { container } = render(
      <MissingHosts sharerName="Dirk" detected={["http://a:1"]} requests={[]} />,
    );
    expect(container.textContent).toBe("");
  });
});
