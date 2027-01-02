<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

if (!class_exists(ErrorBoundary::class)) {
    require_once __DIR__ . '/ErrorBoundary.php';
}

/** Account pages that XenForo would handle in a way the Storm account sign-in cannot allow. */
final class AccountPages
{
    private const NEEDS_PASSWORD = 'You need to log in with a forum password there. If you never set one, request one by email under "Password and security" first.';

    /**
     * The reason to refuse a page, or null. Goes by the action, because several
     * addresses lead to the same one.
     */
    public static function refusal(string $action, string $provider): ?string
    {
        $action = strtolower($action);
        // The account site would still name this member, so ending the link here would end nothing.
        if ($action === 'connectedaccountdisassociate'
            && strtolower($provider) === AccountSignIn::PROVIDER_ID
            && AccountSignIn::origin() !== null) {
            return 'Remove your forum account from a Storm account at ' . AccountSignIn::removalUrl() . ' . ' . self::NEEDS_PASSWORD;
        }
        // XenForo asks for the password before it adds a passkey, but lets a member who has none skip that. Such a
        // passkey would outlast the Storm sign-in that added it. This holds while sign-in is off, so that none slip in.
        if ($action === 'passkeyadd' && AccountSession::storedPassword(\XF::visitor()->user_id) === null) {
            return 'Request a forum password under "Password and security" before you add a passkey.';
        }
        return null;
    }

    /**
     * XenForo ignores the button for a member who has a link, even one the account
     * site has ended. Pressing it therefore starts over.
     */
    public static function startsLink(string $provider): bool
    {
        return strtolower($provider) === AccountSignIn::PROVIDER_ID
            && AccountSignIn::origin() !== null
            && \XF::visitor()->user_id !== 0;
    }

    /** For templates: how to take a forum account off a Storm account. Empty while sign-in is not offered. */
    public static function getRemovalHelp(): string
    {
        return ErrorBoundary::run(__METHOD__, static function (): string {
            if (!AccountSignIn::isOffered()) {
                return '';
            }
            $url = htmlspecialchars(AccountSignIn::removalUrl(), ENT_QUOTES, 'UTF-8');
            return "<p><a href=\"{$url}\">Remove your forum account from a Storm account</a>, even one that is not yours. "
                . htmlspecialchars(self::NEEDS_PASSWORD, ENT_QUOTES, 'UTF-8') . '</p>';
        }, __FILE__, __LINE__);
    }

    /**
     * For templates: what to do about a stranger with access. Empty while sign-in is not offered.
     *
     * The order matters. While the link is there, its owner can sign in again
     * after every password change.
     */
    public static function getRecoverySteps(): string
    {
        return ErrorBoundary::run(__METHOD__, static function (): string {
            if (!AccountSignIn::isOffered()) {
                return '';
            }
            $remove = htmlspecialchars(AccountSignIn::removalUrl(), ENT_QUOTES, 'UTF-8');
            $security = htmlspecialchars(\XF::app()->router('public')->buildLink('canonical:account/security'), ENT_QUOTES, 'UTF-8');
            return "<p>Did someone else get into your account? Do this in order, even if you have just changed your password:</p><ol>
                <li><a href=\"{$remove}\">Remove your forum account from any Storm account</a>, and sign out your other browsers when asked.</li>
                <li><a href=\"{$security}\">Change your forum password</a>.</li>
                <li>On that same page, delete every passkey you do not recognise. A new password does not end those.</li></ol>";
        }, __FILE__, __LINE__);
    }
}
