// The only doorway to Zerodha. It exposes sign-in and read calls and nothing
// else, so no code in this tool can place, change or cancel an order.
import { createRequire } from "node:module";

const { KiteConnect } = createRequire(import.meta.url)("kiteconnect");

export function connect(apiKey) {
  const kite = new KiteConnect({ api_key: apiKey });
  return Object.freeze({
    loginURL: () => kite.getLoginURL(),
    startSession: async (requestToken, apiSecret) => { const s = await kite.generateSession(requestToken, apiSecret); return { accessToken: s.access_token, userId: s.user_id, loginTime: String(s.login_time ?? "") }; },
    useSession: (accessToken) => kite.setAccessToken(accessToken),
    profile: () => kite.getProfile(),
    holdings: () => kite.getHoldings(),
    fundHoldings: () => kite.getMFHoldings(),
    positions: () => kite.getPositions(),
    margins: () => kite.getMargins(),
  });
}
