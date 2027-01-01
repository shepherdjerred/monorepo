<?php

declare(strict_types=1);

namespace Storm\Forum\ConnectedAccount\Provider;

use Storm\Forum\Service\AccountSignIn;
use XF\ConnectedAccount\Provider\AbstractProvider;
use XF\Entity\ConnectedAccountProvider;

/** Lets a Storm account holder sign in to the forum. Staff are refused. */
class StormAccount extends AbstractProvider
{
    public function getOAuthServiceName()
    {
        return 'Storm\Forum:Service\StormAccount';
    }

    public function getProviderDataClass()
    {
        return 'Storm\Forum:ProviderData\StormAccount';
    }

    /** XenForo offers a provider only once an option is set, so this stays off until it is switched on. */
    public function getDefaultOptions()
    {
        return ['enabled' => ''];
    }

    public function isUsable(ConnectedAccountProvider $provider)
    {
        return AccountSignIn::origin() !== null && parent::isUsable($provider);
    }

    public function getOAuthConfig(ConnectedAccountProvider $provider, $redirectUri = null)
    {
        return [
            'key' => 'storm-forum',
            'secret' => AccountSignIn::clientSecret(),
            'redirect' => $redirectUri ?? $this->getRedirectUri($provider),
            'scopes' => [],
        ];
    }
}
