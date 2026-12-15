import { handleProxyRequest } from "@/features/proxy/handler";

export function GET(req: Request): Promise<Response> {
  return handleProxyRequest(req);
}

export function HEAD(req: Request): Promise<Response> {
  return handleProxyRequest(req);
}

export function POST(req: Request): Promise<Response> {
  return handleProxyRequest(req);
}

export function OPTIONS(req: Request): Promise<Response> {
  return handleProxyRequest(req);
}
