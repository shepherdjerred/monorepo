<?php
// Runs only against the disposable local installation, never a deployed forum.
require '/app/forum/src/XF.php';
XF::start('/app/forum');
set_exception_handler(static function (Throwable $error): void {
    fwrite(STDERR, (string)$error . "\n");
    exit(1);
});
$app = XF::setupApp('XF\Cli\App');
$app->start();
$check = static function (bool $condition, string $message): void {
    if (!$condition) { throw new RuntimeException($message); }
};
$map = $app->registry()->get('stormForumMap');
$check(count(array_filter(array_keys($map), fn($key) => str_starts_with($key, 'node:'))) === 22, 'Managed node count incorrect');
$before = $app->db()->fetchOne('SELECT COUNT(*) FROM xf_node');
$app->service('Storm\Forum:Configuration')->apply((require '/opt/storm-forum/runtime/manifest.php')(), 'beta');
$check($before == $app->db()->fetchOne('SELECT COUNT(*) FROM xf_node'), 'Repeat configuration created duplicate nodes');
$check($map === $app->registry()->get('stormForumMap'), 'Repeat configuration changed stable IDs');
$reactions = $app->finder('XF:Reaction')->where('active', true)->order('display_order')->fetch();
$check(count($reactions) === 10, 'Classic reaction choices differ');
$check(array_map(fn($reaction) => (string)$reaction->title, array_values($reactions->toArray())) === ['Like','Agree','Disagree','Funny','Winner','Informative','Useful','Optimistic','Friendly','Creative'], 'Classic reaction titles/order differ');
$check($map['reaction:like'] === 1, 'Native Like ID changed');
$check($app->em()->find('XF:Reaction', $map['reaction:disagree'])->reaction_score === 0, 'Disagree should not punish reputation');
$check($app->options()->registrationSetup['enabled'] === false, 'Registration must begin closed');
foreach (['stormHome' => ['Home', '{{ link(\'storm-home\') }}'], 'stormDocs' => ['Docs', 'https://docs.ts-mc.net'], 'stormMap' => ['LiveMap', 'https://bluemap.ts-mc.net'], 'stormStats' => ['Stats', 'https://stats.ts-mc.net']] as $navKey => [$navTitle, $navLink]) {
    $nav = $app->em()->find('XF:Navigation', $navKey);
    $check($nav !== null && $nav->enabled && ($nav->type_config['link'] ?? null) === $navLink && $nav->getMasterPhrase()->phrase_text === $navTitle, 'Managed navigation mismatch: ' . $navKey);
}
$navigationOrder = array_map(fn($key) => $app->em()->find('XF:Navigation', $key)->display_order, ['stormHome', 'stormMap', 'stormDocs', 'stormStats', 'forums']);
$sortedOrder = $navigationOrder; sort($sortedOrder);
$check($navigationOrder === $sortedOrder && count(array_unique($navigationOrder)) === 5, 'Shared Storm navigation must be Home, LiveMap, Docs, Stats, then Forums');
foreach (['MAIL_SMTP_PASSWORD', 'TURNSTILE_SECRET_KEY'] as $key) {
    $check(!str_contains($app->db()->fetchOne('SELECT GROUP_CONCAT(option_value) FROM xf_option'), getenv($key)), 'Credential leaked into options');
}
echo "Configuration repeatability and secret storage assertions passed.\n";
$makeUser = static function (string $name) use ($app) {
    $existing = $app->finder('XF:User')->where('username', $name)->fetchOne();
    if ($existing) { return $existing; }
    $user = $app->repository('XF:User')->setupBaseUser();
    $user->username = $name;
    $user->email = strtolower($name) . '@example.test';
    $user->user_state = 'valid';
    $user->Auth->setPassword(bin2hex(random_bytes(32)));
    $user->save();
    return $user;
};
$author = $makeUser('LocalAuthor');
$other = $makeUser('LocalOther');
$staff = $app->em()->find('XF:User', 1);
$guest = $app->repository('XF:User')->getGuestUser();
$forum = $app->em()->find('XF:Forum', $map['node:reports']);
$thread = XF::asVisitor($author, function () use ($app, $forum) {
    $creator = $app->service('XF:Thread\Creator', $forum);
    $creator->setContent('PRIVATE-SUPPORT-TEST', 'Private report used only in the disposable integration test.');
    $creator->setIsAutomated();
    $creator->setDiscussionState('visible');
    return $creator->save();
});
$data = $app->service('XF:Attachment\Preparer')->insertDataFromFile(new XF\FileWrapper('/opt/storm-forum/assets/history/attachment-7.png', 'private-test.png'), $author->user_id);
$attachment = $app->em()->create('XF:Attachment');
$attachment->bulkSet(['data_id'=>$data->data_id, 'content_type'=>'post', 'content_id'=>$thread->first_post_id, 'unassociated'=>false]); $attachment->save();
foreach ([[$guest, false], [$author, true], [$other, false], [$staff, true]] as [$visitor, $expected]) {
    $check(XF::asVisitor($visitor, fn() => $thread->canView()) === $expected, 'Private support visibility incorrect for ' . $visitor->username);
    $check(XF::asVisitor($visitor, fn() => $attachment->canView()) === $expected, 'Private attachment visibility incorrect for ' . $visitor->username);
}
$staffForum = $app->em()->find('XF:Forum', $map['node:staff']);
$check(!XF::asVisitor($author, fn() => $staffForum->canView()), 'Member can view staff forum');
$check(XF::asVisitor($staff, fn() => $staffForum->canView()), 'Staff cannot view staff forum');
foreach (['news','rules','general','feedback','bugs','voting','towns','lysergia','boomerville','keystone','marketplace','chaos','games'] as $public) {
    $check(XF::asVisitor($author, fn() => $app->em()->find('XF:Forum', $map['node:' . $public])->canCreateThread()), 'Restored public forum is not open for members: ' . $public);
}
$check(!$author->hasPermission('general', 'submitWithoutApproval'), 'New account can bypass approval');
$check(!$author->hasPermission('conversation', 'start'), 'New account can start messages');
$promotion = $app->em()->find('XF:UserGroupPromotion', $map['promotion:trusted']);
$criteria = $app->criteria('XF:User', $promotion->user_criteria);
$author->message_count = 2;
$author->register_date = time() - 86401;
$check(!$criteria->isMatched($author), 'Two approved posts qualified');
$author->message_count = 3;
$author->register_date = time() - 3600;
$check(!$criteria->isMatched($author), 'Young account qualified');
$author->register_date = time() - 86401;
$check($criteria->isMatched($author), 'Established account did not qualify');
echo "Author/staff privacy, announcement permissions, approval and promotion assertions passed.\n";
$new = $makeUser('LocalModeration' . bin2hex(random_bytes(3)));
$new->register_date = time() - 86401;
$new->save();
$general = $app->em()->find('XF:Forum', $map['node:general']);
$threads = [];
for ($index = 1; $index <= 3; $index++) {
    $candidate = XF::asVisitor($new, function () use ($app, $general, $index) {
        $creator = $app->service('XF:Thread\Creator', $general);
        $creator->setContent('Local moderation fixture ' . $index, 'A post in the disposable test installation.');
        return $creator->save();
    });
    $threads[] = $candidate;
    $check($candidate->discussion_state === 'moderated', 'A new account post was published without approval');
    $check($new->message_count === $index - 1, 'An unapproved post increased the promotion count');
    $candidate->discussion_state = 'visible';
    $candidate->save();
    $check($new->message_count === $index, 'Approved post did not increase the promotion count');
    $app->repository('XF:UserGroupPromotion')->updatePromotionsForUser($new);
    $check(in_array($map['group:trusted'], $new->secondary_group_ids, true) === ($index === 3), 'Promotion did not match actual approved posts');
}
foreach ($threads as $candidate) { $candidate->delete(); }
echo "Actual pending-post counts, staff approval, and third-post promotion passed.\n";
