import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { GuestLanding, GuestViewer } from "../src/kit/guest.js";

afterEach(cleanup);

describe("the Guest's states say what is wrong", () => {
  it("a damaged invite link is not an invite from 'Someone'", () => {
    render(<GuestLanding sharerName="Someone" stage="invite-broken" />);
    expect(screen.getByText("This invite link is damaged")).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
  });

  it("a Sharer who is offline is 'waiting', not 'sharing nothing'", () => {
    render(<GuestViewer sharerName="Dirk" services={[]} selected="" presence="offline" />);
    expect(screen.getByText("Waiting for Dirk's computer")).toBeTruthy();
    expect(screen.queryByText(/isn't sharing anything/)).toBeNull();
  });

  it("an online Sharer with nothing shared still says so", () => {
    render(<GuestViewer sharerName="Dirk" services={[]} selected="" presence="online" />);
    expect(screen.getByText("Dirk isn't sharing anything right now")).toBeTruthy();
  });
});
