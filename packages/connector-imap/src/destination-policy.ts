import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP, isIPv6, type LookupFunction } from "node:net";
import { PROVIDER_PRESETS } from "./presets.js";

/** The error text has no host and no address, because it can get into a log. */
export class DestinationError extends Error {
  override readonly name = "DestinationError";
}

interface ResolvedAddress {
  readonly address: string;
  readonly family: number;
}

export interface DestinationPolicyOptions {
  /** Hosts that the operator adds to the hosts of the presets. */
  readonly allowedHosts?: readonly string[];
  /** Private networks that the operator permits, for example "192.168.5.0/24". */
  readonly allowedPrivateNetworks?: readonly string[];
  /** Only for a test server on the same computer. */
  readonly allowLoopbackForTests?: boolean;
  /** Finds the addresses of a host. The default is the operating system. */
  readonly resolve?: (host: string) => Promise<readonly ResolvedAddress[]>;
}

type Network = readonly [address: string, prefix: number];

const familyOf = (address: string): "ipv4" | "ipv6" => (isIPv6(address) ? "ipv6" : "ipv4");

function listOf(networks: readonly Network[]): BlockList {
  const list = new BlockList();
  for (const [address, prefix] of networks) list.addSubnet(address, prefix, familyOf(address));
  return list;
}

// A BlockList with IPv4 networks also finds IPv4 addresses in the form ::ffff:127.0.0.1.
const LOOPBACK = listOf([
  ["127.0.0.0", 8],
  ["::1", 128],
]);

/** Cloud servers give secrets at these addresses. Nobody can permit them. */
const METADATA = listOf([
  ["169.254.169.254", 32],
  ["168.63.129.16", 32],
  ["100.100.100.200", 32],
  ["fd00:ec2::254", 128],
]);

/** The operator can permit a network only inside these. 100.64.0.0/10 is for carriers and VPNs. */
const PRIVATE_NETWORKS: readonly Network[] = [
  ["10.0.0.0", 8],
  ["172.16.0.0", 12],
  ["192.168.0.0", 16],
  ["100.64.0.0", 10],
  ["fc00::", 7],
];

/** Networks that are not on the public internet. See the IANA special-purpose registries. */
const NOT_PUBLIC = listOf([
  ...PRIVATE_NETWORKS,
  ["0.0.0.0", 8],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
  // Special networks inside 2000::/3. Some of them can contain a hidden IPv4 address.
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
]);

const IPV4_IN_IPV6 = listOf([["::ffff:0:0", 96]]);
const PUBLIC_IPV6 = listOf([["2000::", 3]]);

function parsePrivateNetwork(text: string): Network {
  const [address = "", prefixText = "", ...rest] = text.split("/");
  const prefix = Number(prefixText);
  const isInside =
    rest.length === 0 &&
    isIP(address) !== 0 &&
    /^\d+$/.test(prefixText) &&
    prefix <= (isIPv6(address) ? 128 : 32) &&
    PRIVATE_NETWORKS.some(
      (network) => prefix >= network[1] && listOf([network]).check(address, familyOf(address)),
    );
  if (!isInside) {
    throw new RangeError(`Not a private network in the form address/prefix: ${text}`);
  }
  return [address, prefix];
}

const normalizeHost = (host: string): string => host.toLowerCase().replace(/\.$/, "");

/** Decides where the mail connector may connect. Each IMAP client needs one. */
export class DestinationPolicy {
  readonly #hosts: ReadonlySet<string>;
  readonly #privateNetworks: BlockList;
  readonly #allowLoopback: boolean;
  readonly #resolve: NonNullable<DestinationPolicyOptions["resolve"]>;

  constructor(options: DestinationPolicyOptions = {}) {
    const presetHosts = PROVIDER_PRESETS.map(({ host }) => host);
    this.#hosts = new Set([...presetHosts, ...(options.allowedHosts ?? [])].map(normalizeHost));
    this.#privateNetworks = listOf((options.allowedPrivateNetworks ?? []).map(parsePrivateNetwork));
    this.#allowLoopback = options.allowLoopbackForTests ?? false;
    this.#resolve = options.resolve ?? ((host) => dnsLookup(host, { all: true }));
  }

  checkHost(host: string): void {
    if (!this.#hosts.has(normalizeHost(host))) {
      throw new DestinationError("The mail server is not in the list of permitted hosts.");
    }
    // Node.js does not call `lookup` for an IP address.
    if (isIP(host)) this.checkAddress(host);
  }

  checkAddress(address: string): void {
    if (!this.#isAddressAllowed(address)) {
      throw new DestinationError("The mail server has an address that is not permitted.");
    }
  }

  /**
   * Give this to `net.connect()` or `tls.connect()`. Node.js then connects only to an address that
   * was checked here, so a DNS answer cannot change between the check and the connection.
   */
  readonly lookup: LookupFunction = (host, options, callback) => {
    this.#resolve(host).then(
      (addresses) => {
        const [first] = addresses;
        try {
          if (!first) throw new DestinationError("The mail server has no address.");
          for (const { address } of addresses) this.checkAddress(address);
        } catch (error) {
          callback(error as Error, "");
          return;
        }
        if (options.all) callback(null, [...addresses]);
        else callback(null, first.address, first.family);
      },
      (error: unknown) => callback(error as Error, ""),
    );
  };

  #isAddressAllowed(address: string): boolean {
    if (isIP(address) === 0) return false;
    const family = familyOf(address);
    if (METADATA.check(address, family)) return false;
    if (LOOPBACK.check(address, family)) return this.#allowLoopback;
    if (this.#privateNetworks.check(address, family)) return true;
    if (NOT_PUBLIC.check(address, family)) return false;
    return (
      family === "ipv4" || IPV4_IN_IPV6.check(address, family) || PUBLIC_IPV6.check(address, family)
    );
  }
}
