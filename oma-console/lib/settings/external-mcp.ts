/** External MCP servers a campaign's tool connects through: telling two addresses apart, and the page that adds one. */

type Endpoint = { id: string; url: string; auth: "headers" | "oauth"; authorized: boolean };

/** Whether two addresses are the same server. */
export function sameMcpAddress(a: string, b: string) {
  const first = URL.parse(a), second = URL.parse(b);
  return Boolean(first && second && first.href === second.href);
}

/** A server that asks for a sign-in works only once the owner signed in. */
export const signedInToMcp = ({ auth, authorized }: Pick<Endpoint, "auth" | "authorized">) => auth !== "oauth" || authorized;

/** The registered server at an address: one that is signed in comes first. */
export function endpointAt<T extends Endpoint>(endpoints: T[], url: string): T | undefined {
  const found = endpoints.filter((endpoint) => sameMcpAddress(endpoint.url, url));
  return found.find(signedInToMcp) ?? found[0];
}

/**
 * The External MCP page, ready to connect one campaign tool. It names the tool only: the page looks its address up on
 * the server, so a link can't fill in an address of its own.
 */
export const externalMcpSetupPath = (campaign: string, tool: string) => `/connections/external-mcp?${new URLSearchParams({ campaign, tool })}`;
