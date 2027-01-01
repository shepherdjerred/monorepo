<?php

declare(strict_types=1);

namespace Storm\Forum\ConnectedAccount\Service;

use OAuth\Common\Consumer\CredentialsInterface;
use OAuth\Common\Http\Client\ClientInterface;
use OAuth\Common\Http\Exception\TokenResponseException;
use OAuth\Common\Http\Uri\Uri;
use OAuth\Common\Http\Uri\UriInterface;
use OAuth\Common\Storage\TokenStorageInterface;
use OAuth\OAuth2\Service\AbstractService;
use OAuth\OAuth2\Token\StdOAuth2Token;
use Storm\Forum\Service\AccountSignIn;

/** OAuth2 client for the Storm account site, on the open-source library XenForo uses. */
class StormAccount extends AbstractService
{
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

    protected function parseAccessTokenResponse($responseBody)
    {
        $data = json_decode($responseBody, true);
        if (!is_array($data) || !is_string($data['access_token'] ?? null) || $data['access_token'] === '') {
            throw new TokenResponseException('The Storm account site returned no access token');
        }
        $token = new StdOAuth2Token();
        $token->setAccessToken($data['access_token']);
        $token->setLifetime(AccountSignIn::PASS_SECONDS);
        return $token;
    }
}
