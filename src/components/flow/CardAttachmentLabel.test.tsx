// @vitest-environment jsdom
import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { CardAttachmentLabel } from "./CardAttachmentLabel";

afterEach(cleanup);

describe("card attachment labels", () => {
  it("names the master on an attached card", () => {
    const view = render(<CardAttachmentLabel parentId="parent" masterName="Centrifuge" />);
    const label = view.container.querySelector<HTMLElement>("[data-card-master]");

    expect(label?.getAttribute("data-card-master")).toBe("parent");
    expect(label?.textContent).toContain("Centrifuge");
  });

  it("renders nothing for an independent card", () => {
    const view = render(<CardAttachmentLabel masterName="Centrifuge" />);
    expect(view.container.firstChild).toBeNull();
  });
});
