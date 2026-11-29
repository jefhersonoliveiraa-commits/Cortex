import { describe, expect, it, vi } from "vitest";
import { render, screen, act } from "@testing-library/react";
import React, { useState } from "react";
import { CrashRecovery } from "./CrashRecovery";

vi.mock("../stores/notification-store", () => ({ toast: { info: vi.fn() } }));

let explode = 0;
function Bomb() {
  const [n] = useState(() => Math.random());
  if (explode > 0) { explode -= 1; throw new Error("boom"); }
  return <p>ok {n > -1 ? "vivo" : ""}</p>;
}

describe("CrashRecovery", () => {
  it("rebuilds the interface after a rendering error instead of leaving it blank", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    explode = 2; // the concurrent render and React's synchronous retry both fail
    await act(async () => { render(<CrashRecovery><Bomb /></CrashRecovery>); });
    expect(await screen.findByText(/ok vivo/)).toBeTruthy();
  });

  it("shows a reload message when it keeps failing", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    function Always(): React.ReactElement { throw new Error("sempre"); }
    await act(async () => { render(<CrashRecovery><Always /></CrashRecovery>); });
    expect(await screen.findByRole("button", { name: "Recarregar" })).toBeTruthy();
  });
});
