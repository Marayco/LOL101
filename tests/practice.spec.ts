import {
  test,
  expect,
  type Page,
  type APIRequestContext,
} from "@playwright/test";
const headers = { "X-101-Client": "protocol-v1" };
const operatorUrl =
  process.env.ONE01_E2E_OPERATOR_URL ?? "http://127.0.0.1:4175";
async function connection(request: APIRequestContext) {
  return (await request.get("/api/connection", { headers })).json();
}
async function cancelActive(request: APIRequestContext) {
  const c = await connection(request),
    s = c.host?.session;
  if (s && !["canceled", "completed", "failed"].includes(s.phase))
    await request.post(`/api/v1/sessions/${s.id}/cancel`, {
      headers,
      data: { commandId: crypto.randomUUID(), revision: s.revision },
    });
}
async function lobby(page: Page) {
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
  await page
    .getByRole("button", { name: "Request session", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Join demo lobby" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Join demo lobby" }).click();
  await expect(
    page.getByRole("button", { name: "Ready to start", exact: true }),
  ).toBeVisible();
}
async function begin(page: Page) {
  await lobby(page);
  await page
    .getByRole("button", { name: "Ready to start", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Finish demo & review" }),
  ).toBeVisible({ timeout: 12000 });
}
test.beforeEach(async ({ page, request }) => {
  await request.post(operatorUrl + "/api/operator/demo/connection", {
    headers,
    data: { connected: true },
  });
  await cancelActive(request);
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  await expect(
    page.getByRole("heading", {
      name: /Practice|Session complete\./,
    }),
  ).toBeVisible();
  const adjust = page.getByRole("button", { name: "Adjust practice setup" });
  if (await adjust.isVisible()) await adjust.click();
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
});
test.afterEach(async ({ request }) => cancelActive(request));
test("full customized flow, sample review, repeat and cancellation", async ({
  page,
}) => {
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.getByRole("button", { name: "Change your champion" }).click();
  await page.getByRole("textbox", { name: "Search champions" }).fill("Lux");
  await page.getByRole("button", { name: "Select Lux", exact: true }).click();
  await page.getByRole("button", { name: "Iron", exact: true }).click();
  await begin(page);
  await page.screenshot({ path: "test-results/session.png", fullPage: true });
  await page.getByRole("button", { name: "Finish demo & review" }).click();
  await expect(page.getByText("Sample review · Demo data")).toBeVisible();
  await page.screenshot({ path: "test-results/review.png", fullPage: true });
  await page.getByRole("button", { name: "Repeat this setup" }).click();
  await expect(
    page.getByRole("button", { name: "Join demo lobby" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Cancel session", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
  await expect(
    page.getByRole("heading", { name: "Lux", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Iron", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.screenshot({
    path: "test-results/final-preview.png",
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
test("cancel preparation, expire readiness on host clock and start a fresh request", async ({
  page,
}) => {
  await page
    .getByRole("button", { name: "Request session", exact: true })
    .click();
  await page
    .getByRole("button", { name: "Cancel session", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
  await lobby(page);
  await page.screenshot({ path: "test-results/ready.png", fullPage: true });
  await expect(
    page.getByRole("status").filter({ hasText: "Ready check expired" }),
  ).toBeVisible({ timeout: 20000 });
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
  await lobby(page);
  await page
    .getByRole("button", { name: "Ready to start", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Champion select.", exact: true }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Cancel session", exact: true })
    .click();
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
});
test("Bot Host controls are separate and a disconnect cannot silently start a match", async ({
  page,
  request,
  context,
}) => {
  const operator = await context.newPage();
  await operator.goto(operatorUrl);
  await expect(
    operator.getByRole("heading", { name: "Bot Host.", exact: true }),
  ).toBeVisible();
  await lobby(page);
  await operator.getByRole("button", { name: "Disconnect simulator" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Simulator connection lost." }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeDisabled();
  await operator.getByRole("button", { name: "Reconnect simulator" }).click();
  await expect(
    page.getByRole("button", { name: "Request session", exact: true }),
  ).toBeEnabled();
  const c = await connection(request);
  expect(c.host.session.phase).toBe("failed");
  expect(c.host.session.startIssued).toBe(false);
  await operator.screenshot({
    path: "test-results/bot-host.png",
    fullPage: true,
  });
  await operator.close();
});
test("lane and Iron preset share one setup; future ranks stay disabled", async ({
  page,
}) => {
  await page.getByRole("combobox", { name: "Your lane" }).selectOption("Top");
  await expect(
    page.getByRole("heading", { name: "Zed", exact: true }),
  ).toBeVisible();
  for (const rank of [
    "Iron",
    "Bronze",
    "Silver",
    "Gold",
    "Platinum",
    "Emerald",
    "Diamond",
    "Master",
    "Grandmaster",
    "Challenger",
  ]) {
    const choice = page.getByRole("button", { name: rank, exact: true });
    if (rank === "Iron") {
      await expect(choice).toBeEnabled();
      await expect(choice).toHaveAttribute("aria-pressed", "true");
    } else {
      await expect(choice).toBeDisabled();
      await expect(choice).toHaveAttribute("aria-pressed", "false");
    }
  }
  await page.reload();
  await expect(page.getByRole("combobox", { name: "Your lane" })).toHaveValue(
    "Top",
  );
  await expect(
    page.getByRole("button", { name: "Iron", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await page.getByRole("button", { name: "Change opponent champion" }).click();
  await page
    .getByRole("textbox", { name: "Search champions" })
    .fill("cho'gath");
  await page
    .getByRole("button", { name: "Select Cho'Gath", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Cho'Gath", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "test-results/desktop-setup.png",
    fullPage: true,
  });
});
test("champion images load from Data Dragon and fall back to initials", async ({
  page,
}) => {
  const pixel = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
    "base64",
  );
  await page.route("https://ddragon.leagueoflegends.com/**", (route) =>
    route.request().url().endsWith("/Ahri_0.jpg")
      ? route.fulfill({ contentType: "image/png", body: pixel })
      : route.abort(),
  );
  await page.reload();
  const card = (side: string) =>
    page.locator(`.champion-card.${side} .champion-art`);
  await expect(card("player").locator("img")).toBeVisible();
  await expect(card("opponent").locator("img")).toHaveCount(0);
  await expect(card("opponent")).toHaveText("Z");
});
test("mobile layout and keyboard dialogs remain usable", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({
    path: "test-results/mobile-setup.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
  await page.getByRole("button", { name: "Change opponent champion" }).click();
  await page
    .getByRole("textbox", { name: "Search champions" })
    .fill("no such champion");
  await expect(
    page.getByText("No champions found. Try another name."),
  ).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).not.toBeVisible();
  await page
    .getByRole("complementary")
    .getByRole("button", { name: "Connection", exact: true })
    .click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await begin(page);
  await page
    .getByRole("button", { name: "Leave session", exact: true })
    .click();
  await page.getByRole("button", { name: "Continue session" }).click();
  await page.getByRole("button", { name: "Finish demo & review" }).click();
  await expect(page.getByText("Sample review · Demo data")).toBeVisible();
  await page.screenshot({
    path: "test-results/mobile-review.png",
    fullPage: true,
  });
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= window.innerWidth,
    ),
  ).toBe(true);
});
test("setup, picker, session, review and pairing dialog pass accessibility checks", async ({
  page,
}) => {
  const { default: AxeBuilder } = await import("@axe-core/playwright");
  async function check() {
    const result = await new AxeBuilder({ page })
      .withTags(["wcag2a", "wcag2aa", "wcag21aa"])
      .analyze();
    expect(
      result.violations.map((v) => ({
        id: v.id,
        nodes: v.nodes.map((n) => ({
          target: n.target,
          summary: n.failureSummary,
        })),
      })),
    ).toEqual([]);
  }
  await check();
  await page.getByRole("button", { name: "Change your champion" }).click();
  await check();
  await page.keyboard.press("Escape");
  await begin(page);
  await check();
  await page.getByRole("button", { name: "Finish demo & review" }).click();
  await expect(page.getByText("Sample review · Demo data")).toBeVisible();
  await check();
  await page
    .getByRole("complementary")
    .getByRole("button", { name: "Connection", exact: true })
    .click();
  await check();
});
