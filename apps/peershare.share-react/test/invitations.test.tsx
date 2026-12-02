import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AcceptedInvitations, whenOpened } from "../src/kit/invitations.js";

afterEach(cleanup);

const now = new Date("2026-12-10T12:00:00Z");
const day = (n: number) => new Date(now.getTime() - n * 86_400_000);

describe("AcceptedInvitations", () => {
  it("shows nothing when there are none", () => {
    const { container } = render(<AcceptedInvitations invitations={[]} />);
    expect(container.textContent).toBe("");
  });

  it("lists each, with a link to open it", () => {
    render(
      <AcceptedInvitations
        now={now}
        invitations={[
          { sharerPeerId: "A", sharerName: "Dirk", href: "/invite#join=a", lastOpened: day(0) },
          { sharerPeerId: "B", sharerName: "Eve", href: "/invite#join=b", lastOpened: day(3) },
        ]}
      />,
    );
    expect(screen.getByText("Dirk")).toBeTruthy();
    expect(screen.getByText("Last opened 3 days ago")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open Eve's services" }).getAttribute("href")).toBe(
      "/invite#join=b",
    );
  });

  it("deletes only after asking, and says it is for ever", async () => {
    const onForget = vi.fn();
    render(
      <AcceptedInvitations
        now={now}
        onForget={onForget}
        invitations={[
          { sharerPeerId: "A", sharerName: "Dirk", href: "/invite", lastOpened: day(0) },
        ]}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Delete Dirk's invitation" }));
    expect(onForget).not.toHaveBeenCalled();
    expect(await screen.findByText(/Delete Dirk's invitation for ever\?/)).toBeTruthy();
    // Cancelling keeps it.
    fireEvent.click(screen.getByRole("button", { name: "Keep it" }));
    expect(onForget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Delete Dirk's invitation" }));
    fireEvent.click(await screen.findByRole("button", { name: "Delete for ever" }));
    expect(onForget).toHaveBeenCalledWith("A");
  });
});

describe("whenOpened", () => {
  it("says it the way a person would", () => {
    expect(whenOpened(day(0), now)).toBe("today");
    expect(whenOpened(day(1), now)).toBe("yesterday");
    expect(whenOpened(day(5), now)).toBe("5 days ago");
    expect(whenOpened(day(30), now)).toBe("2026-11-10");
  });
});
