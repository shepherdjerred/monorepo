<?php

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\MinecraftLinks;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}

final class Minecraft extends \XF\Pub\Controller\AbstractController
{
    public function actionIndex(): \XF\Mvc\Reply\View
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\View {
            $this->assertRegistrationRequired();
            $this->app()->response()->setHeaders(['Cache-Control' => 'no-store', 'Referrer-Policy' => 'no-referrer']);
            $userId = (int) \XF::visitor()->user_id;
            $links = $this->service('Storm\Forum:MinecraftLinks');
            $linked = $links->linkedPlayer($userId);
            $available = is_string(getenv('STORM_FORUM_MINECRAFT_LINK_TOKEN'))
                && strlen(getenv('STORM_FORUM_MINECRAFT_LINK_TOKEN')) >= 32;
            $code = $available && !$linked && $this->isPost() ? $links->issue($userId) : null;
            return $this->view('Storm\Forum:Minecraft', 'storm_minecraft_link', [
                'linked' => $linked,
                'available' => $available,
                'code' => $code,
                'codeMinutes' => MinecraftLinks::CODE_MINUTES,
            ]);
        }, __FILE__, __LINE__);
    }
}
