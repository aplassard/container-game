import { fireEvent, render } from "@testing-library/react";
import { useState } from "react";
import { describe, expect, it } from "vitest";
import type { Unit } from "../src/game/choices.js";
import { ArrangeLots } from "../src/ui/play/widgets.js";

function Harness() {
  const [units, setUnits] = useState<Unit[]>([
    { color: "red", lot: 0, fresh: true },
    { color: "blue", lot: 1, fresh: false },
  ]);
  return <ArrangeLots units={units} prices={[1, 2, 3, 4]} onChange={setUnits} label="Prices" />;
}

describe("ArrangeLots", () => {
  it("keeps the focus on a container moved with the arrow keys", () => {
    const r = render(<Harness />);
    const unit = r.getByTestId("arrange-unit-0");
    unit.focus();
    fireEvent.keyDown(unit, { key: "ArrowRight" });
    expect((document.activeElement as HTMLElement | null)?.dataset.unit).toBe("0");
    fireEvent.keyDown(document.activeElement as HTMLElement, { key: "ArrowRight" });
    expect((document.activeElement as HTMLElement | null)?.dataset.unit).toBe("0");
    const lot2 = r.getByTestId("arrange").querySelectorAll(".arrange-lot")[2];
    expect(lot2?.querySelector('[data-unit="0"]')).not.toBeNull();
  });
});
