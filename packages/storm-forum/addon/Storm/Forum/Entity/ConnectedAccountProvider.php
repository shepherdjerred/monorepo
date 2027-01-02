<?php

declare(strict_types=1);

namespace Storm\Forum\Entity;

use Storm\Forum\Service\AccountSignIn;
use Storm\Forum\Service\ErrorBoundary;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__) . '/Service/ErrorBoundary.php';
}

class ConnectedAccountProvider extends XFCP_ConnectedAccountProvider
{
    protected function _preSave()
    {
        parent::_preSave();
        ErrorBoundary::run(__METHOD__, function (): void {
            // Only switching on is refused. Switching off always works.
            if ($this->provider_id === AccountSignIn::PROVIDER_ID
                && AccountSignIn::isSwitchedOn($this)
                && AccountSignIn::origin() === null) {
                throw new \XF\PrintableException(AccountSignIn::NOT_CONFIGURED);
            }
        }, __FILE__, __LINE__);
    }
}
