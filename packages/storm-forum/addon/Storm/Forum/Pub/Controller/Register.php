<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\AccountPages;
use Storm\Forum\Service\AccountSignIn;
use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}

class Register extends XFCP_Register
{
    public function actionConnectedAccount(\XF\Mvc\ParameterBag $params)
    {
        // XenForo has checked the form by now, so nobody else's page can drop a link.
        ErrorBoundary::run(__METHOD__, function () use ($params): void {
            $provider = is_string($params->provider_id) ? $params->provider_id : '';
            if ($this->isPost() && AccountPages::startsLink($provider)) {
                AccountSignIn::dropLinks(\XF::visitor()->user_id);
            }
        }, __FILE__, __LINE__);
        return parent::actionConnectedAccount($params);
    }
}
