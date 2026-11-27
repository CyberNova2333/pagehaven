"""名单 API 的带凭据请求只发送到指定的 HTTPS 端点。"""
from urllib.request import HTTPRedirectHandler, build_opener


class _RejectRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_opener = build_opener(_RejectRedirect())


def open_api(request, *, timeout):
    if request.type != "https":
        raise ValueError("名单 API 需要 HTTPS")
    return _opener.open(request, timeout=timeout)
