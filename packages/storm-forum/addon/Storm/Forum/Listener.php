<?php

declare(strict_types=1);

namespace Storm\Forum;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\HistoryRecords;

if (!class_exists(ErrorBoundary::class)) {
    require_once __DIR__ . '/Service/ErrorBoundary.php';
}
if (!class_exists(HistoryRecords::class)) {
    require_once __DIR__ . '/Service/HistoryRecords.php';
}

final class Listener
{
    public static function publicPage(\XF\Pub\App $app, array &$params): void
    {
        ErrorBoundary::run(__METHOD__, static function () use ($app, &$params): void {
            $theme = \Storm\Forum\Service\ThemeCatalog::season($app->registry()->get('stormForumSeason'));
            \Storm\Forum\Service\ThemeCatalog::theme($theme);
            $params['stormPublicTheme'] = $theme;
            $params['stormBrandRevision'] = \Storm\Forum\Service\ThemeCatalog::brandRevision();
            $params['stormAssetsRevision'] = \Storm\Forum\Service\ThemeCatalog::assetsRevision();
            $map = $app->registry()->get('stormForumMap');
            if (!is_array($map) || !isset($map['node:recovery'])) {
                throw new \RuntimeException('Configure account recovery before serving requests');
            }
            $recoveryId = HistoryRecords::id($map['node:recovery']);
            $params['stormRecoveryForum'] = $recoveryId === null ? null : $app->find('XF:Forum', $recoveryId);
        }, __FILE__, __LINE__);
    }

    public static function mailTransport(\XF\Container $container, ?\Symfony\Component\Mailer\Transport\TransportInterface &$transport): void
    {
        ErrorBoundary::run(__METHOD__, static function () use (&$transport): void {
            $settings = (require '/opt/storm-forum/runtime/manifest.php')();
            $transport = new \Storm\Forum\Mail\RequiredStartTlsTransport($settings['smtpHost'], $settings['smtpPort'], false);
            $transport->setUsername(self::credential('MAIL_SMTP_USERNAME'));
            $transport->setPassword(self::credential('MAIL_SMTP_PASSWORD'));
        }, __FILE__, __LINE__);
    }

    public static function appSetup(\XF\App $app): void
    {
        ErrorBoundary::run(__METHOD__, static function () use ($app): void {
            $settings = (require '/opt/storm-forum/runtime/manifest.php')();
            $options = $app->options();
            $options->emailTransport = [
                'emailTransport' => 'smtp',
                'smtpHost' => $settings['smtpHost'],
                'smtpPort' => $settings['smtpPort'],
                'smtpSsl' => false,
                'smtpLoginUsername' => self::credential('MAIL_SMTP_USERNAME'),
                'smtpLoginPassword' => self::credential('MAIL_SMTP_PASSWORD'),
            ];
            $options->extraCaptchaKeys = array_replace($options->extraCaptchaKeys, [
                'turnstileSiteKey' => self::credential('TURNSTILE_SITE_KEY'),
                'turnstileSecretKey' => self::credential('TURNSTILE_SECRET_KEY'),
            ]);
            // The native implementation otherwise treats missing keys as a valid CAPTCHA.
            // This listener throws before processing registrations when credentials are absent.
        }, __FILE__, __LINE__);
    }

    public static function visitorSetup(\XF\Entity\User &$visitor): void
    {
        ErrorBoundary::run(__METHOD__, static function () use (&$visitor): void {
            if (\Storm\Forum\Service\AccountSession::refuses($visitor)) {
                $visitor = \XF::repository('XF:User')->getGuestUser();
            }
        }, __FILE__, __LINE__);
    }

    /** @param string $action */
    public static function accountPages(\XF\Mvc\Controller $controller, $action, \XF\Mvc\ParameterBag $params): void
    {
        ErrorBoundary::run(__METHOD__, static function () use ($controller, $action, $params): void {
            $provider = is_string($params->provider_id) ? $params->provider_id : '';
            if (!$controller instanceof \XF\Pub\Controller\AccountController) {
                return;
            }
            $refusal = \Storm\Forum\Service\AccountPages::refusal($action, $provider);
            if ($refusal !== null) {
                throw $controller->exception($controller->error($refusal, 403));
            }
        }, __FILE__, __LINE__);
    }

    private static function credential(string $name): string
    {
        $value = getenv($name);
        if ($value === false || $value === '') {
            throw new \RuntimeException("Missing runtime credential: {$name}");
        }
        return $value;
    }
}
