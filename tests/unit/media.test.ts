import { afterEach, describe, expect, it, vi } from "vitest";
import { cloudinaryConfig, cloudinarySignature } from "@/lib/cloudinary";
import { menuImageUrl, mediaStore, sniffImage } from "@/lib/media";

afterEach(() => vi.unstubAllEnvs());

describe("cloudinary", () => {
  it("signs requests the way Cloudinary documents", () => {
    // Example from Cloudinary's "Generating authentication signatures" guide.
    expect(cloudinarySignature({ eager: "w_400,h_300,c_pad|w_260,h_200,c_crop", public_id: "sample_image", timestamp: 1315060510 }, "abcd"))
      .toBe("bfd09f95f331f558cbd1320e67aa8d488770583e");
  });
  it("reads CLOUDINARY_URL and falls back to Supabase Storage without it", () => {
    vi.stubEnv("CLOUDINARY_URL", "");
    expect(cloudinaryConfig()).toBeNull();
    expect(mediaStore()).toBe("supabase");
    vi.stubEnv("CLOUDINARY_URL", "cloudinary://123456:s3cr%2Ft@demo-cafe");
    expect(cloudinaryConfig()).toMatchObject({ key: "123456", secret: "s3cr/t", cloud: "demo-cafe", apiBase: "https://api.cloudinary.com" });
    expect(mediaStore()).toBe("cloudinary");
    vi.stubEnv("CLOUDINARY_URL", "https://not-a-cloudinary-url");
    expect(cloudinaryConfig()).toBeNull();
  });
  it("only honours the test API override outside production", () => {
    vi.stubEnv("CLOUDINARY_URL", "cloudinary://k:s@c");
    vi.stubEnv("CLOUDINARY_API_BASE", "http://127.0.0.1:9000/");
    vi.stubEnv("NODE_ENV", "production");
    expect(cloudinaryConfig()?.apiBase).toBe("https://api.cloudinary.com");
    vi.stubEnv("NODE_ENV", "development");
    expect(cloudinaryConfig()?.apiBase).toBe("http://127.0.0.1:9000");
  });
});

describe("menu image URLs", () => {
  const dp = "https://abc.supabase.co/";
  it("builds resized Cloudinary URLs", () => {
    expect(menuImageUrl(dp, "cld:demo/v1712/cafeos/t1/products/u1.jpg", "thumb"))
      .toBe("https://res.cloudinary.com/demo/image/upload/c_fill,g_auto,w_160,h_160,f_auto,q_auto/v1712/cafeos/t1/products/u1.jpg");
    expect(menuImageUrl(dp, "cld:demo/v1/x.jpg", "banner")).toContain("w_1200,h_400");
    expect(menuImageUrl(dp, "cld:bad host/v1/x.jpg")).toBeNull();
  });
  it("keeps Supabase Storage URLs for older images", () => {
    expect(menuImageUrl(dp, "t1/products/a b.png")).toBe("https://abc.supabase.co/storage/v1/object/public/menu-media/t1/products/a%20b.png");
    expect(menuImageUrl(dp, null)).toBeNull();
  });
  it("trusts file bytes, not names", () => {
    expect(sniffImage(new Uint8Array([0xff, 0xd8, 0xff, 0]))?.ext).toBe("jpg");
    expect(sniffImage(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
  });
});
