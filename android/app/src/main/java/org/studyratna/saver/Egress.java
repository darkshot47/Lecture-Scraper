package org.studyratna.saver;

import org.json.JSONObject;

import java.net.HttpURLConnection;
import java.net.URL;

/**
 * Egress — "mera traffic kis desh se ja raha hai?"
 *
 * KYUN (aapki probe table se):
 *   cf-ray=a62789730e918ade-AMS
 *
 * `AMS` = Amsterdam. User Kanpur (India) me hai. Matlab request India se nahi,
 * Europe ke edge se ja rahi hai = phone par **VPN/proxy ON** hai.
 *
 * Isi wajah se:
 *   - token 16m purana (fresh) hone par bhi player 502 deta hai
 *   - CloudFront signed cookie 403 deta hai (IP-bound)
 *   - pehle jab VPN off tha / India se gaya tha, wahi master 200 de raha tha
 *
 * CloudFront signed cookie IP-restricted ho sakti hai. Token ke andar jo IP
 * likha tha (India wala), aur request jo IP se ja rahi hai (Amsterdam), unka
 * mismatch = 403/502. "IP block" nahi — **IP mismatch**.
 */
final class Egress {

    private Egress() {
    }

    /** "IN / Mumbai / AS55836 / 1.2.3.4" jaisa jawab. Fail par "?". */
    static String describe() {
        String[] urls = {
                "https://ipinfo.io/json",
                "https://ipapi.co/json/",
        };
        for (String u : urls) {
            String body = get(u);
            if (body == null || body.isEmpty()) continue;
            try {
                JSONObject o = new JSONObject(body);
                String ip = o.optString("ip", "");
                String country = o.optString("country", "");
                String city = o.optString("city", "");
                String org = o.optString("org", o.optString("org_name", ""));
                if (ip.isEmpty() && country.isEmpty()) continue;
                StringBuilder sb = new StringBuilder();
                if (!country.isEmpty()) sb.append(country);
                if (!city.isEmpty()) sb.append(" / ").append(city);
                if (!ip.isEmpty()) sb.append(" · ").append(ip);
                if (!org.isEmpty()) sb.append(" · ").append(org);
                return sb.toString();
            } catch (Exception ignored) {
            }
        }
        return "?";
    }

    /** Aapke edge ka code (cf-ray se) — VPN ka sabse seedha saboot. */
    static String cfRayEdge(String ray) {
        if (ray == null || ray.isEmpty()) return "";
        int dash = ray.lastIndexOf('-');
        return dash > 0 ? ray.substring(dash + 1) : "";
    }

    /**
     * Aapka traffic Cloudflare ke kis colo tak jaata hai + kya TLS/Proxy dikh raha
     * hai. BOM/DEL = India se seedha; AMS = Jio ka route Europe le ja raha hai
     * (ya carrier-grade proxy). 502 isi colo se aa raha hai.
     */
    static String route() {
        // 1) Cloudflare trace — colo + IP + TLS + proxy headers
        String trace = get("https://www.cloudflare.com/cdn-cgi/trace");
        if (trace != null && !trace.isEmpty()) {
            String colo = "", loc = "", ip = "", tls = "", warp = "", proxy = "";
            for (String line : trace.split("\n")) {
                int eq = line.indexOf('=');
                if (eq <= 0) continue;
                String k = line.substring(0, eq).trim();
                String v = line.substring(eq + 1).trim();
                if ("colo".equals(k)) colo = v;
                else if ("loc".equals(k)) loc = v;
                else if ("ip".equals(k)) ip = v;
                else if ("tls".equals(k)) tls = v;
                else if ("warp".equals(k)) warp = v;
                else if ("http".equals(k)) proxy = v;
            }
            StringBuilder sb = new StringBuilder();
            if (!colo.isEmpty()) sb.append("colo=").append(colo);
            if (!loc.isEmpty()) sb.append(" loc=").append(loc);
            if (!ip.isEmpty()) sb.append(" ip=").append(ip);
            if (!tls.isEmpty()) sb.append(" tls=").append(tls);
            if (!warp.isEmpty() && !"off".equals(warp)) sb.append(" warp=").append(warp);
            if (!proxy.isEmpty()) sb.append(" http=").append(proxy);
            return sb.toString();
        }
        // 2) fallback: simple reachability of the player page
        Http.Res h = Http.head("https://player.studyratna.org/", "");
        return h.status == 0 ? "trace fail · page " + h.error : "trace fail · page HTTP " + h.status;
    }

    /**
     * Page-load test: WebView me asli page kholne par Cloudflare challenge aata
     * hai ya nahi. Challenge aaye = Cloudflare "bot" maan raha hai (502 ki dusri
     * wajah). Page normal khule = challenge nahi, dikkat sirf playlist path par.
     */
    static String pageLoad() {
        DocFetch.Res r = DocFetch.get("https://player.studyratna.org/", "", null, 20000);
        if (r == null) return "?"; 
        String t = r.text == null ? "" : r.text;
        String flag = "";
        if (t.contains("just a moment") || t.contains("cf-browser-verification")
                || t.contains("challenge-platform") || t.contains("cf-chl")) {
            flag = "CHALLENGE";
        } else if (r.status == 200) {
            flag = "page khula";
        } else if (r.status == 0) {
            flag = "reach nahi (" + (r.note == null ? "?" : r.note) + ")";
        }
        return "HTTP " + r.status + " · " + (flag.isEmpty() ? (t.length() + " B") : flag);
    }

    private static String get(String url) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(url).openConnection();
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setRequestProperty("User-Agent", Http.UA);
            c.setRequestProperty("Accept", "application/json");
            int code = c.getResponseCode();
            if (code != 200) return null;
            java.io.InputStream in = c.getInputStream();
            java.io.ByteArrayOutputStream bo = new java.io.ByteArrayOutputStream();
            byte[] buf = new byte[4096];
            int n;
            while ((n = in.read(buf)) > 0) bo.write(buf, 0, n);
            in.close();
            return new String(bo.toByteArray(), "UTF-8");
        } catch (Throwable t) {
            return null;
        } finally {
            if (c != null) c.disconnect();
        }
    }
}
