import { describe, expect, it } from "vitest";
import { DestinationError, DestinationPolicy, PROVIDER_PRESETS } from "../src/index.js";

type Address = { address: string; family: number };

const policyFor = (addresses: string[], options = {}) =>
  new DestinationPolicy({
    allowedHosts: ["mail.example.test"],
    resolve: async () =>
      addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 })),
    ...options,
  });

const lookup = (policy: DestinationPolicy, options = { all: true }): Promise<unknown> =>
  new Promise((resolve, reject) => {
    policy.lookup("mail.example.test", options, (err, result) =>
      err ? reject(err) : resolve(result),
    );
  });

describe("DestinationPolicy hosts", () => {
  it("permits each preset host", () => {
    const policy = new DestinationPolicy();
    for (const { host } of PROVIDER_PRESETS) expect(() => policy.checkHost(host)).not.toThrow();
  });

  it("permits a host that the operator adds, in any letter case", () => {
    const policy = new DestinationPolicy({ allowedHosts: ["Mail.Example.test"] });
    expect(() => policy.checkHost("mail.example.TEST.")).not.toThrow();
  });

  it.each([
    "mail.example.test",
    "imap.gmail.com.example.test",
    "evil-imap.gmail.com",
    "localhost",
    "127.0.0.1",
    "",
  ])("refuses the unknown host %j", (host) => {
    expect(() => new DestinationPolicy().checkHost(host)).toThrow(DestinationError);
  });

  it("checks the address too when the permitted host is an IP address", () => {
    const policy = new DestinationPolicy({ allowedHosts: ["127.0.0.1", "8.8.8.8"] });
    expect(() => policy.checkHost("127.0.0.1")).toThrow(DestinationError);
    expect(() => policy.checkHost("8.8.8.8")).not.toThrow();
  });
});

const BLOCKED = [
  "127.0.0.1",
  "127.8.8.8",
  "0.0.0.0",
  "10.0.0.1",
  "172.16.0.1",
  "172.31.255.255",
  "192.168.1.1",
  "100.64.0.1",
  "169.254.169.254",
  "168.63.129.16",
  "100.100.100.200",
  "192.0.2.1",
  "198.18.0.1",
  "224.0.0.1",
  "255.255.255.255",
  "::",
  "::1",
  "fe80::1",
  "fe80::1%eth0",
  "fc00::1",
  "fd00:ec2::254",
  "ff02::1",
  "::ffff:127.0.0.1",
  "::ffff:a9fe:a9fe",
  "::127.0.0.1",
  "64:ff9b::7f00:1",
  "2002:7f00:1::",
  "2001:db8::1",
  "2001::1",
  "not-an-address",
];

describe("DestinationPolicy addresses", () => {
  it.each(BLOCKED)("blocks %s, and a name that resolves to it", async (address) => {
    const policy = policyFor([address]);
    expect(() => policy.checkAddress(address)).toThrow(DestinationError);
    await expect(lookup(policy)).rejects.toThrow(DestinationError);
  });

  it.each(["8.8.8.8", "172.32.0.1", "100.128.0.1", "::ffff:8.8.8.8", "2607:f8b0:4004:c07::6c"])(
    "permits the public address %s",
    (address) => {
      expect(() => new DestinationPolicy().checkAddress(address)).not.toThrow();
    },
  );

  it("refuses a name if only one of its addresses is blocked", async () => {
    await expect(lookup(policyFor(["8.8.8.8", "10.0.0.1"]))).rejects.toThrow(DestinationError);
  });

  it("refuses a name that has no address", async () => {
    await expect(lookup(policyFor([]))).rejects.toThrow(DestinationError);
  });

  it("gives all addresses, or only the first one, as Node.js asks", async () => {
    const policy = policyFor(["8.8.8.8", "8.8.4.4"]);
    const all = (await lookup(policy)) as Address[];
    expect(all.map(({ address }) => address)).toEqual(["8.8.8.8", "8.8.4.4"]);
    expect(await lookup(policy, { all: false })).toBe("8.8.8.8");
  });

  it("keeps the error of the name server", async () => {
    const error = Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    const policy = policyFor([], { resolve: async () => Promise.reject(error) });
    await expect(lookup(policy)).rejects.toMatchObject({ code: "ENOTFOUND" });
  });

  it("does not put the host or the address in the error text", () => {
    const policy = policyFor([]);
    for (const check of [
      () => policy.checkHost("secret-host.test"),
      () => policy.checkAddress("10.1.2.3"),
    ]) {
      expect(check).toThrow(/^(?!.*(secret-host|10\.1\.2\.3))/);
    }
  });
});

describe("DestinationPolicy private networks", () => {
  it("permits only the private network that the operator adds", () => {
    const policy = policyFor([], { allowedPrivateNetworks: ["192.168.5.0/24", "fd12:3456::/32"] });
    expect(() => policy.checkAddress("192.168.5.20")).not.toThrow();
    expect(() => policy.checkAddress("::ffff:192.168.5.20")).not.toThrow();
    expect(() => policy.checkAddress("fd12:3456::9")).not.toThrow();
    expect(() => policy.checkAddress("192.168.6.20")).toThrow(DestinationError);
    expect(() => policy.checkAddress("10.0.0.1")).toThrow(DestinationError);
  });

  it("never permits a metadata address, also in a permitted network", () => {
    const policy = policyFor([], { allowedPrivateNetworks: ["100.64.0.0/10", "fc00::/7"] });
    expect(() => policy.checkAddress("100.64.0.1")).not.toThrow();
    expect(() => policy.checkAddress("100.100.100.200")).toThrow(DestinationError);
    expect(() => policy.checkAddress("fd00:ec2::254")).toThrow(DestinationError);
  });

  it.each([
    "127.0.0.0/8",
    "169.254.0.0/16",
    "0.0.0.0/0",
    "10.0.0.0/7",
    "8.8.8.0/24",
    "::1/128",
    "10.0.0.1",
    "10.0.0.0/33",
    "10.0.0.0/x",
    "example.test/8",
  ])("refuses the setting %s", (network) => {
    expect(() => policyFor([], { allowedPrivateNetworks: [network] })).toThrow(RangeError);
  });

  it("permits loopback only with the test option", () => {
    const policy = policyFor([], { allowLoopbackForTests: true });
    expect(() => policy.checkAddress("127.0.0.1")).not.toThrow();
    expect(() => policy.checkAddress("::1")).not.toThrow();
    expect(() => policy.checkAddress("10.0.0.1")).toThrow(DestinationError);
  });
});
