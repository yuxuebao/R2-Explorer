import { expect, test } from "@playwright/test";
import { BUCKET, b64Encode, deleteObject, uploadFile } from "./helpers";

const BASE = "http://127.0.0.1:8787";

/**
 * A minimal single-page PDF. The dashboard does not parse it — it hands a blob
 * to the browser's native viewer — so only "is this plausibly a PDF" matters
 * for the assertions below.
 */
const PDF_SOURCE = [
	"%PDF-1.4",
	"1 0 obj",
	"<< /Type /Catalog /Pages 2 0 R >>",
	"endobj",
	"2 0 obj",
	"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
	"endobj",
	"3 0 obj",
	"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>",
	"endobj",
	"4 0 obj",
	"<< /Length 44 >>",
	"stream",
	"BT /F1 24 Tf 100 700 Td (E2E PDF) Tj ET",
	"endstream",
	"endobj",
	"trailer",
	"<< /Size 5 /Root 1 0 R >>",
	"startxref",
	"0",
	"%%EOF",
	"",
].join("\n");

test.describe("PDF preview", () => {
	const key = "e2e-preview.pdf";
	const plainKey = "e2e-preview-typed-as-text.pdf";
	const pdf = Buffer.from(PDF_SOURCE, "utf-8");

	test.beforeAll(async ({ request }) => {
		await uploadFile(request, key, pdf, "application/pdf");
		// Same bytes, but the object claims to be text: proves the MIME type the
		// preview passes to the browser comes from the object metadata.
		await uploadFile(request, plainKey, pdf, "text/plain");
	});

	test.afterAll(async ({ request }) => {
		await deleteObject(request, key);
		await deleteObject(request, plainKey);
	});

	test("serves the PDF with the uploaded MIME type and exact bytes", async ({
		request,
	}) => {
		const resp = await request.get(
			`${BASE}/api/buckets/${BUCKET}/${b64Encode(key)}`,
		);
		expect(resp.status()).toBe(200);
		expect(resp.headers()["content-type"]).toBe("application/pdf");

		const body = await resp.body();
		expect(body.length).toBe(pdf.length);
		expect(body.equals(pdf)).toBe(true);
	});

	test("opens it in an iframe backed by a blob URL", async ({ page }) => {
		await page.goto(`/${BUCKET}/files`);
		await expect(page.locator(`text=${key}`)).toBeVisible({ timeout: 10_000 });

		await page.locator(`text=${key}`).dblclick();

		const frame = page.locator("iframe.pdf-frame");
		await expect(frame).toBeVisible({ timeout: 15_000 });

		const src = await frame.getAttribute("src");
		expect(src?.startsWith("blob:")).toBe(true);

		// A blob with the wrong type makes the native viewer render raw PDF text,
		// so check what the viewer actually received rather than just the iframe.
		const blob = await page.evaluate(async () => {
			const iframe = document.querySelector(
				"iframe.pdf-frame",
			) as HTMLIFrameElement | null;
			if (!iframe?.src) return null;
			const res = await fetch(iframe.src);
			const data = await res.blob();
			return { type: data.type, size: data.size };
		});
		expect(blob).not.toBeNull();
		expect(blob?.type).toBe("application/pdf");
		expect(blob?.size).toBe(pdf.length);
	});

	test("leaves the native viewer unsandboxed", async ({ page }) => {
		await page.goto(`/${BUCKET}/files`);
		await expect(page.locator(`text=${key}`)).toBeVisible({ timeout: 10_000 });

		await page.locator(`text=${key}`).dblclick();

		const frame = page.locator("iframe.pdf-frame");
		await expect(frame).toBeVisible({ timeout: 15_000 });

		// Chrome's built-in PDF viewer is a scripted plugin page. A `sandbox`
		// attribute — even `allow-same-origin` on its own — makes Chrome show
		// "This page has been blocked" where the document should be, so the
		// preview used to be an empty grey panel. The same happens with a `csp`
		// attribute: the plugin is disabled along with the scripts. The viewer
		// therefore needs a plain iframe.
		expect(await frame.getAttribute("sandbox")).toBeNull();
		expect(await frame.getAttribute("csp")).toBeNull();
	});

	test("keeps the object's own MIME type when it is not a PDF", async ({
		page,
	}) => {
		await page.goto(`/${BUCKET}/files`);
		await expect(page.locator(`text=${plainKey}`)).toBeVisible({
			timeout: 10_000,
		});

		await page.locator(`text=${plainKey}`).dblclick();

		const frame = page.locator("iframe.pdf-frame");
		await expect(frame).toBeVisible({ timeout: 15_000 });

		const type = await page.evaluate(async () => {
			const iframe = document.querySelector(
				"iframe.pdf-frame",
			) as HTMLIFrameElement | null;
			if (!iframe?.src) return null;
			const res = await fetch(iframe.src);
			return (await res.blob()).type;
		});
		// text/plain, not application/pdf and not application/octet-stream: the
		// preview must replay what the object was stored as.
		expect(type).toBe("text/plain");
	});
});
