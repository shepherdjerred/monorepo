<?php

declare(strict_types=1);

// Native controller regressions in the disposable licensed fixture; no tokens leave memory.
require __DIR__ . '/fixtures/native-integer.php';
require '/app/forum/src/XF.php';
XF::start('/app/forum');
set_exception_handler(static function (Throwable $error): void {
    fwrite(STDERR, 'Presentation fixture failed: ' . get_class($error) . "\n");
    exit(1);
});
$app = XF::setupApp('XF\Cli\App');
$app->start();
$check = static function (bool $condition, string $message): void {
    if (!$condition) {
        throw new RuntimeException($message);
    }
};
$nodes = $app->registry()->get('stormForumMap');
$guest = $app->repository('XF:User')->getGuestUser();
$staff = $app->em()->find('XF:User', 1);
$request = $app->request();
$controller = $app->controller(Storm\Forum\Pub\Controller\Theme::class, $request);
$viewer = XF::asVisitor($guest, fn() => $controller->actionViewer());
$check($viewer->getParam('data')['viewer'] === null, 'Guest viewer endpoint exposed an account');
$viewer = XF::asVisitor($staff, fn() => $controller->actionViewer());
$data = $viewer->getParam('data');
$check($data['viewer']['id'] === $staff->user_id && $data['viewer']['username'] === $staff->username, 'Viewer endpoint lost native identity');
$check($data['viewer']['alerts'] === $staff->alerts_unviewed && $data['viewer']['conversations'] === $staff->conversations_unread, 'Viewer unread counts differ from native state');
$fields = array_keys($data['viewer']);
sort($fields);
$check(
    $fields === ['alerts', 'avatar', 'conversations', 'id', 'minecraftName', 'profile', 'username'],
    'Viewer endpoint exposed unnecessary account data',
);
$check($data['viewer']['minecraftName'] === 'MinecraftFixture', 'Viewer omitted the verified game name');
$identity = (string) $app->templater()->renderMacro(
    'public:storm_minecraft_identity',
    'player',
    ['player' => $staff->storm_minecraft_player],
);
$check(
    str_contains($identity, 'https://stats.ts-mc.net/player/11111111-1111-4111-8111-111111111111')
    && str_contains($identity, 'https://livemap.ts-mc.net/?follow=MinecraftFixture'),
    'Native profile links did not use the verified UUID and LiveMap follow mode',
);
foreach ($data['links'] as $route => $url) {
    if ($route === 'register' && !$app->options()->registrationSetup['enabled']) {
        $check($url === null, 'Closed registration exposed a signup action');
        continue;
    }
    $params = $route === 'logout' ? ['t' => $app['csrf.token']] : [];
    $check($url === $app->router('public')->buildLink('canonical:' . $route, null, $params), 'Viewer bypassed native account routes or logout CSRF protection');
}
$news = XF::asVisitor($staff, fn() => $controller->actionAnnouncement())->getParam('data')['announcement'];
$latestPublic = $app->finder('XF:Thread')->where('node_id', $nodes['node:news'])
    ->where('discussion_state', 'visible')->order('post_date', 'DESC')
    ->order('thread_id', 'DESC')->fetchOne();
$check($latestPublic && $news === [
    'title' => $latestPublic->title,
    'url' => $app->router('public')->buildLink('canonical:threads', $latestPublic),
], 'The latest public forum announcement did not match the native news thread');
$request->set('forum', $nodes['node:reports']);
$request->set('theme', 'halloween');
$reply = XF::asVisitor($staff, fn() => $controller->actionCard());
$check($reply->getResponseCode() === 404, 'Staff request exposed a private forum share card');
$request->set('forum', $nodes['node:general']);
$request->set('theme', '');
$request->set('v', \Storm\Forum\Service\ThemeCatalog::brandRevision());
$reply = XF::asVisitor($guest, fn() => $controller->actionCard());
$check($reply instanceof XF\Mvc\Reply\Redirect && str_contains($reply->getUrl(), 'theme=' . $app->registry()->get('stormForumSeason')), 'Public share card did not use the calendar');
$check(str_contains($reply->getUrl(), 'v=' . \Storm\Forum\Service\ThemeCatalog::brandRevision()), 'Calendar redirect discarded the artwork revision');
$request->set('theme', 'halloween');
$reply = XF::asVisitor($guest, fn() => $controller->actionCard());
$check($reply instanceof XF\Mvc\Reply\View && $reply->getResponseType() === 'raw', 'Public card did not render as an image');
$check($app->response()->contentType() === 'image/png', 'Public card did not set the native response content type');
$check(str_starts_with(file_get_contents($reply->getParam('path')), "\x89PNG\r\n\x1a\n"), 'Public card output was not a PNG');
$reply = XF::asVisitor($guest, fn() => $controller->actionPreferences());
$data = $reply->getParam('data');
$check($data['preferences']['appearance'] === 'system', 'Fresh guest appearance is not System');
$cookie = XF::generateRandomString(16);
$token = XF::$time . ',' . ($app['csrf.validator'])($cookie, XF::$time);
$posted = ['storm_mode' => 'system', 'storm_theme' => 'auto', 'storm_effects' => '0', 'storm_preferences_api' => '1', 't' => $token];
$postRequest = new XF\Http\Request(new XF\InputFilterer(), $posted, [], ['csrf' => $cookie], ['REQUEST_METHOD' => 'POST', 'HTTP_HOST' => '127.0.0.1', 'REQUEST_URI' => '/storm-theme/preferences']);
$misc = $app->controller(XF\Pub\Controller\MiscController::class, $postRequest);
$reply = XF::asVisitor($guest, fn() => $misc->actionStyle());
$check($reply instanceof XF\Mvc\Reply\View && $reply->getResponseType() === 'json', 'Guest preferences did not save through the native handler');
$check($reply->getParam('data')['preferences'] === ['version' => 1, 'appearance' => 'system', 'theme' => 'auto', 'effects' => false], 'Saved preferences do not match the request');
$member = $app->finder('XF:User')->where('username', 'LocalAuthor')->fetchOne();
$selection = $member->style_id;
try {
    $member->style_id = 1;
    $member->save();
    $preferences = XF::asVisitor($member, fn() => $app->service('Storm\Forum:Preferences')->current());
    $check(in_array($preferences['appearance'], ['system','light','dark'], true) && $preferences['theme'] === 'auto', 'Existing native style could not share appearance preferences');
    $check(stormNativeInteger($app->db()->fetchOne('SELECT style_id FROM xf_user WHERE user_id = ?', $member->user_id)) === 1, 'Reading preferences changed an existing native style');
} finally {
    $member->style_id = $selection;
    $member->save();
}
echo "Guest System saves, effects preferences, public calendar cards, and staff-requested private-card exclusion passed.\n";
