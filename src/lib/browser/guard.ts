import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { isPublicAddress, parsePublicUrl } from "./policy";

export async function assertPublicUrl(raw: string): Promise<string> {
  const url = parsePublicUrl(raw);
  const host = url.hostname;
  if (!isIP(host)) {
    const records = await lookup(host, { all: true, verbatim: true });
    if (records.length === 0 || records.some((record) => !isPublicAddress(record.address))) {
      throw new Error("That host is not a public page.");
    }
  }
  return url.toString();
}
