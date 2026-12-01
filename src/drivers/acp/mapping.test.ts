import { describe, expect, it } from "vitest";
import { configOptions } from "./mapping.ts";

describe("configOptions", () => {
  it("keeps each value's description and _meta, and leaves them out when absent", () => {
    const options = configOptions([
      {
        id: "model",
        name: "Model",
        category: "model",
        type: "select",
        currentValue: "fast",
        options: [
          { value: "fast", name: "Fast", description: "200K context window.", _meta: { vendor: { load: 40 } } },
          { value: "plain", name: "Plain" },
          { value: "odd", name: "Odd", description: 3, _meta: "not an object" },
          { name: "No value" },
        ],
      },
    ]);
    expect(options).toEqual([
      {
        id: "model",
        name: "Model",
        category: "model",
        currentValue: "fast",
        values: [
          { value: "fast", name: "Fast", description: "200K context window.", meta: { vendor: { load: 40 } } },
          { value: "plain", name: "Plain" },
          { value: "odd", name: "Odd" },
        ],
      },
    ]);
  });
});
