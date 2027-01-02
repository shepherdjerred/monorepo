<?php

// What the Storm account sign-in uses: connected accounts, the login plugin, the
// session, and the open-source OAuth library (Lusitanian/PHPoAuthLib) XenForo
// bundles. Each name comes from one of these add-ons, never from XenForo's files:
//
// - AbstractProvider, AbstractProviderData: Zentro/XFDiscordCAProvider (MIT)
// - AbstractProvider::isUsable(): 7Cav/xenforo-keycloak-sso (GPL-3.0), line 38 of
//   https://github.com/7Cav/xenforo-keycloak-sso/blob/3b28fa35855fe3f2ab8ee051a4477004e20e3ed7/src/addons/Cav7/Keycloak/ConnectedAccount/Provider/Keycloak.php
// - Login::completeLogin(): litespeedtech/lscache-xf2 (GPL-3.0)
// - Login::logoutVisitor(): lw-addons/XenForo2-SelfAccountDelete (MIT)
// - Mail and its methods: lw-addons/XenForo2-SelfAccountDelete (MIT)
// - Session, get() and set(): OpenXBL/OpenXBL-XenForo (MIT)
// - Session::changeUser(): litespeedtech/lscache-xf2 (GPL-3.0)
// - GuzzleException: the open-source HTTP library (guzzle/guzzle) that XenForo bundles

namespace XF\ConnectedAccount\Provider {
    abstract class AbstractProvider
    {
        /** @return string */
        abstract public function getOAuthServiceName();

        /** @return string */
        public function getProviderDataClass() {}

        /** @return array<string, string> */
        public function getDefaultOptions() {}

        /** @return bool */
        public function isUsable(\XF\Entity\ConnectedAccountProvider $provider) {}

        /**
         * @param string|null $redirectUri
         * @return array<string, mixed>
         */
        abstract public function getOAuthConfig(\XF\Entity\ConnectedAccountProvider $provider, $redirectUri = null);

        /** @return string */
        public function getRedirectUri(\XF\Entity\ConnectedAccountProvider $provider) {}

    }
}

namespace XF\ConnectedAccount\ProviderData {
    abstract class AbstractProviderData
    {
        /** @return string */
        abstract public function getDefaultEndpoint();

        /** @return string */
        abstract public function getProviderKey();

        /** @return mixed */
        public function requestFromEndpoint(string $key) {}
    }
}

namespace XF\ControllerPlugin {
    class Login
    {
        /**
         * @param bool $remember
         * @return mixed
         */
        public function completeLogin(\XF\Entity\User $user, $remember) {}

        /** @return mixed */
        public function logoutVisitor() {}
    }
}

namespace XF\Session {
    class Session
    {
        /** @return mixed */
        public function get(string $key) {}

        public function set(string $key, mixed $value): void {}

        /** @return \XF\Session\Session */
        public function changeUser(\XF\Entity\User $user) {}
    }
}

namespace OAuth\Common\Consumer {
    interface CredentialsInterface {}
}

namespace GuzzleHttp\Exception {
    interface GuzzleException extends \Throwable {}
}

namespace OAuth\Common\Exception {
    class Exception extends \Exception {}
}

namespace OAuth\Common\Http\Client {
    interface ClientInterface {}
}

namespace OAuth\Common\Http\Exception {
    class TokenResponseException extends \OAuth\Common\Exception\Exception {}
}

namespace OAuth\Common\Http\Uri {
    interface UriInterface {}

    class Uri implements UriInterface
    {
        public function __construct(?string $uri = null) {}
    }
}

namespace OAuth\Common\Storage {
    interface TokenStorageInterface {}
}

namespace OAuth\Common\Token {
    interface TokenInterface {}
}

namespace OAuth\OAuth2\Service {
    abstract class AbstractService
    {
        public const AUTHORIZATION_METHOD_HEADER_BEARER = 1;

        /**
         * @param string|\OAuth\Common\Http\Uri\UriInterface $path
         * @param string $method
         * @param array<string, string>|null $body
         * @param array<string, string> $extraHeaders
         * @return string
         */
        public function request($path, $method = 'GET', $body = null, array $extraHeaders = []) {}

        /** @var \OAuth\Common\Http\Uri\UriInterface|null */
        protected $baseApiUri;

        /**
         * @param array<string> $scopes
         * @param bool $stateParameterInAuthUrl
         */
        public function __construct(
            \OAuth\Common\Consumer\CredentialsInterface $credentials,
            \OAuth\Common\Http\Client\ClientInterface $httpClient,
            \OAuth\Common\Storage\TokenStorageInterface $storage,
            $scopes = [],
            ?\OAuth\Common\Http\Uri\UriInterface $baseApiUri = null,
            $stateParameterInAuthUrl = false,
        ) {}

        /** @return \OAuth\Common\Http\Uri\UriInterface */
        abstract public function getAuthorizationEndpoint();

        /** @return \OAuth\Common\Http\Uri\UriInterface */
        abstract public function getAccessTokenEndpoint();

        /** @return int */
        protected function getAuthorizationMethod() {}

        /**
         * @param string $responseBody
         * @return \OAuth\Common\Token\TokenInterface
         */
        abstract protected function parseAccessTokenResponse($responseBody);
    }
}

namespace OAuth\OAuth2\Token {
    class StdOAuth2Token implements \OAuth\Common\Token\TokenInterface
    {
        public function setAccessToken(string $accessToken): void {}

        public function setLifetime(int $lifetime): void {}
    }
}

namespace XF\Mail {
    class Mail
    {
        /** @return $this */
        public function setToUser(\XF\Entity\User $user) {}

        /** @return $this */
        public function setTemplate(string $name) {}

        public function send(): mixed {}
    }
}

// Source: lw-addons/XenForo2-SelfAccountDelete (MIT); $data: Xon/XenForo2-PasswordTools (MIT).

namespace XF\Job {
    abstract class AbstractJob
    {
        /** @var array<string, mixed> */
        protected $data;

        /**
         * @param float $maxRunTime
         * @return JobResult
         */
        abstract public function run($maxRunTime);

        /** @return JobResult */
        public function complete() {}

        /** @return JobResult */
        public function resume() {}
    }
}
