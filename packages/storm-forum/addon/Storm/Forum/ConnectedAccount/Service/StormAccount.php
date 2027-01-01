<?php

declare(strict_types=1);

namespace Storm\Forum\ConnectedAccount\Service;

use GuzzleHttp\Exception\GuzzleException;
use OAuth\Common\Consumer\CredentialsInterface;
use OAuth\Common\Exception\Exception as OAuthException;
use OAuth\Common\Http\Client\ClientInterface;
use OAuth\Common\Http\Exception\TokenResponseException;
use OAuth\Common\Http\Uri\Uri;
use OAuth\Common\Http\Uri\UriInterface;
use OAuth\Common\Storage\TokenStorageInterface;
use OAuth\OAuth2\Service\AbstractService;
use OAuth\OAuth2\Token\StdOAuth2Token;
use Storm\Forum\Service\AccountSession;
use Storm\Forum\Service\AccountSignIn;

/** OAuth2 client for the Storm account site, on the open-source library XenForo uses. */
class StormAccount extends AbstractService
{
    private static ?\Throwable $requestFailure = null;

    public function __construct(
        CredentialsInterface $credentials,
        ClientInterface $httpClient,
        TokenStorageInterface $storage,
        $scopes = [],
        ?UriInterface $baseApiUri = null,
    ) {
        parent::__construct($credentials, $httpClient, $storage, $scopes, $baseApiUri, true);
        $this->baseApiUri = new Uri(AccountSignIn::requireOrigin() . '/');
    }

    public function getAuthorizationEndpoint()
    {
        return new Uri(AccountSignIn::requireOrigin() . '/oauth/authorize');
    }

    public function getAccessTokenEndpoint()
    {
        return new Uri(AccountSignIn::requireOrigin() . '/oauth/token');
    }

    protected function getAuthorizationMethod()
    {
        return self::AUTHORIZATION_METHOD_HEADER_BEARER;
    }

    /** Why the account site did not say who signed in, if it refused or did not answer. XenForo only reports that it has no data. */
    public static function requestFailure(): ?\Throwable
    {
        return self::$requestFailure;
    }

    public function request($path, $method = 'GET', $body = null, array $extraHeaders = [])
    {
        try {
            return parent::request($path, $method, $body, $extraHeaders);
        } catch (GuzzleException|OAuthException $error) {
            self::$requestFailure = $error;
            throw $error;
        }
    }

    protected function parseAccessTokenResponse($responseBody)
    {
        $data = json_decode($responseBody, true);
        if (!is_array($data) || !is_string($data['access_token'] ?? null) || $data['access_token'] === '') {
            throw new TokenResponseException('The Storm account site returned no access token');
        }
        AccountSession::stormAnswered();
        $token = new StdOAuth2Token();
        $token->setAccessToken($data['access_token']);
        $token->setLifetime(AccountSignIn::PASS_SECONDS);
        return $token;
    }
}
