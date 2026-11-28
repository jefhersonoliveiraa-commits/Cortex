import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ProgramMonitorOverlays } from "./ProgramMonitorOverlays";
import { useColorMonitorStore } from "../../../stores/color-monitor-store";

afterEach(() => {
  cleanup();
  useColorMonitorStore.setState({ falseColor: false });
});

describe("Program monitor false colour", () => {
  it("shows the IRE band overlay and legend only while toggled on", () => {
    render(<ProgramMonitorOverlays />);
    expect(screen.queryByTestId("false-color-overlay")).toBeNull();
    // Córtex: no badge on the video while it is off; it is switched on from the scopes panel.
    expect(screen.queryByLabelText("Desligar falsa cor")).toBeNull();
    act(() => useColorMonitorStore.getState().setFalseColor(true));
    expect(screen.getByTestId("false-color-overlay")).toBeTruthy();
    expect(screen.getByText("Skin")).toBeTruthy();
    expect(screen.getByText("Clipped")).toBeTruthy();
    // the badge switches it off again
    fireEvent.click(screen.getByLabelText("Desligar falsa cor"));
    expect(screen.queryByTestId("false-color-overlay")).toBeNull();
  });
});
