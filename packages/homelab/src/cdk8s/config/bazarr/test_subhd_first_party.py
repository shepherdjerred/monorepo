"""Unit test for SubHDProvider first-party browser /v1/* protocol."""

import unittest
from typing import TYPE_CHECKING
from unittest.mock import patch

if TYPE_CHECKING:
    from . import subhd, test_subhd
else:
    import test_subhd
    from subliminal_patch.providers import subhd


class FirstPartyBrowserTests(unittest.TestCase):
    def test_first_party_browser_v1_endpoints(self) -> None:
        calls: list[tuple[str, str, object]] = []
        responses = [
            {"id": "sess_subhd_1"},
            {"id": "tab_subhd_1", "tabId": "tab_subhd_1"},
            {"result": {"ready": "complete", "challenge": False, "path": "/a/sid", "prepare": True}},
            {"result": {"prepared": True}},
            {"result": {"ready": "complete", "challenge": False, "path": "/down/sid", "prepare": False}},
            {"result": {"success": True, "url": "https://dl.subhd.me/file.srt"}},
            {"closed": True},
        ]

        def fake_request(method: str, path: str, body: object = None) -> object:
            calls.append((method, path, body))
            return responses.pop(0)

        with patch.dict(
            "os.environ",
            {
                "SUBHD_BROWSER_URL": "http://browser.browser.svc.cluster.local:7490",
                "SUBHD_BROWSER_TOKEN": "tok-bazarr",
                "SUBHD_BROWSER_PROFILE": "subhd",
            },
            clear=True,
        ):
            provider = subhd.SubhdProvider()
            provider.initialize()
            with patch.object(provider, "browser_request", side_effect=fake_request), patch.object(provider, "_pace"):
                url = provider.authorize_download(test_subhd.fixture_subtitle())
        self.assertEqual(url, "https://dl.subhd.me/file.srt")
        self.assertEqual(
            [path for _, path, _ in calls],
            [
                "/v1/profiles/subhd/start",
                "/v1/tabs/open",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/evaluate",
                "/v1/tabs/tab_subhd_1/close",
            ],
        )


if __name__ == "__main__":
    unittest.main()
