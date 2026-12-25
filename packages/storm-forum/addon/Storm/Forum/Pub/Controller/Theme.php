<?php

declare(strict_types=1);

namespace Storm\Forum\Pub\Controller;

use Storm\Forum\Service\ErrorBoundary;
use Storm\Forum\Service\HistoryRecords;
use Storm\Forum\Service\RequiredFile;

if (!class_exists(ErrorBoundary::class)) {
    require_once dirname(__DIR__, 2) . '/Service/ErrorBoundary.php';
}
if (!class_exists(HistoryRecords::class)) {
    require_once dirname(__DIR__, 2) . '/Service/HistoryRecords.php';
}
if (!class_exists(RequiredFile::class)) {
    require_once dirname(__DIR__, 2) . '/Service/RequiredFile.php';
}

final class Theme extends \XF\Pub\Controller\AbstractController
{
    protected function json(array $data): \XF\Mvc\Reply\View
    {
        $this->app()->response()->setHeaders(['Cache-Control' => 'no-store', 'Vary' => 'Origin']);
        $reply = $this->view('Storm\Forum:Json', '', ['data' => $data]);
        $reply->setResponseType('json');
        return $reply;
    }

    protected function cors(): void
    {
        $origin = $this->request->getServer('HTTP_ORIGIN');
        if (!$origin) {
            return;
        }
        $host = parse_url($this->options()->boardUrl, PHP_URL_HOST);
        $allowed = ['https://docs.ts-mc.net', 'https://stats.ts-mc.net', 'https://livemap.ts-mc.net', rtrim($this->options()->boardUrl, '/')];
        if (in_array($host, ['localhost','127.0.0.1'], true)) {
            $allowed[] = 'http://127.0.0.1:18797';
            $allowed[] = 'http://localhost:18797';
        }
        if (!in_array($origin, $allowed, true)) {
            throw $this->exception($this->noPermission());
        }
        $this->app()->response()->setHeaders(['Access-Control-Allow-Origin' => $origin, 'Access-Control-Allow-Credentials' => 'true', 'Vary' => 'Origin']);
    }

    public function actionIndex(): \XF\Mvc\Reply\View
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\View {
            $this->cors();
            $theme = \Storm\Forum\Service\ThemeCatalog::season($this->app()->registry()->get('stormForumSeason'));
            \Storm\Forum\Service\ThemeCatalog::theme($theme);
            return $this->json(['themeId' => $theme, 'revision' => RequiredFile::sha256('/opt/storm-theme/catalog.json')]);
        }, __FILE__, __LINE__);
    }

    public function actionPreferences(): \XF\Mvc\Reply\AbstractReply
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\AbstractReply {
            $this->cors();
            if ($this->isPost()) {
                $this->request->set('storm_preferences_api', '1');
                return $this->rerouteController(\XF\Pub\Controller\MiscController::class, 'Style');
            }
            $service = $this->service('Storm\Forum:Preferences');
            $preferences = $service->current();
            $service->publish($preferences);
            return $this->json(['preferences' => $preferences, 'csrf' => $this->app()['csrf.token']]);
        }, __FILE__, __LINE__);
    }

    public function actionViewer(): \XF\Mvc\Reply\View
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\View {
            $this->cors();
            $user = \XF::visitor();
            $links = [];
            foreach (['login','register','account','account/alerts','conversations','logout','storm-minecraft'] as $route) {
                $links[$route] = $this->buildLink('canonical:' . $route, null, $route === 'logout' ? ['t' => $this->app()['csrf.token']] : []);
            }
            if (!$this->options()->registrationSetup['enabled']) {
                $links['register'] = null;
            }
            return $this->json(['viewer' => $user->user_id ? [
                'id' => $user->user_id, 'username' => $user->username,
                'minecraftName' => $user->storm_minecraft_player['name'] ?? null,
                'avatar' => $user->getAvatarUrl('s', 'custom', true) ?: null,
                'profile' => $this->buildLink('canonical:members', $user),
                'alerts' => $user->alerts_unviewed, 'conversations' => $user->conversations_unread,
            ] : null, 'links' => $links]);
        }, __FILE__, __LINE__);
    }

    public function actionAnnouncement(): \XF\Mvc\Reply\View
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\View {
            $guest = $this->app()->repository('XF:User')->getGuestUser();
            $announcement = \XF::asVisitor($guest, function () {
                $map = $this->app()->registry()->get('stormForumMap');
                if (!is_array($map) || !isset($map['node:news'])) {
                    throw new \RuntimeException('The announcement forum is not configured.');
                }
                $forum = $this->app()->find('XF:Forum', HistoryRecords::id($map['node:news']) ?? 0);
                if (!$forum || !$forum->canView()) {
                    return null;
                }
                $thread = $this->app()->finder('XF:Thread')->where('node_id', $forum->node_id)
                    ->where('discussion_state', 'visible')->order('post_date', 'DESC')->order('thread_id', 'DESC')
                    ->with('Forum')->fetchOne();
                return $thread && $thread->canView()
                    ? ['title' => $thread->title, 'url' => $this->buildLink('canonical:threads', $thread)]
                    : null;
            });
            return $this->json(['announcement' => $announcement]);
        }, __FILE__, __LINE__);
    }

    public function actionCard(): \XF\Mvc\Reply\AbstractReply
    {
        return ErrorBoundary::run(__METHOD__, function (): \XF\Mvc\Reply\AbstractReply {
            // Always check as a guest, even if the requester has a signed-in session.
            $guest = $this->app()->repository('XF:User')->getGuestUser();
            $card = \XF::asVisitor($guest, function () {
                $surface = $this->filter('surface', 'str');
                if ($surface === 'docs') {
                    $pages = RequiredFile::jsonArray('/opt/storm-theme/docs.json');
                    $path = $this->filter('path', 'str');
                    if (!isset($pages[$path])) {
                        return null;
                    }
                    return ['title' => $pages[$path], 'section' => 'Player documentation', 'description' => 'Build, explore, and find your way around The Storm.'];
                }
                $threadId = $this->filter('thread', 'uint');
                $forumId = $this->filter('forum', 'uint');
                if ($threadId) {
                    $thread = $this->em()->find('XF:Thread', $threadId, ['Forum']);
                    $threadForum = $thread?->Forum;
                    if (!$thread || $threadForum === null || !$thread->canView()) {
                        return null;
                    }
                    return ['title' => $thread->title, 'section' => $threadForum->title, 'description' => 'Join the conversation on The Storm.'];
                }
                if ($forumId) {
                    $forum = $this->em()->find('XF:Forum', $forumId);
                    if (!$forum || !$forum->canView()) {
                        return null;
                    }
                    return ['title' => $forum->title, 'section' => 'The Storm community', 'description' => 'Read the latest discussions and share your next adventure.'];
                }
                if (!\XF::visitor()->hasPermission('general', 'view')) {
                    return null;
                }
                return ['title' => 'Welcome to The Storm', 'section' => 'Minecraft Java + Bedrock', 'description' => 'A place to build, explore, and catch up. Server IP: ts-mc.net'];
            });
            if (!$card) {
                return $this->notFound();
            }
            $theme = $this->filter('theme', 'str');
            if ($theme === '') {
                $theme = \Storm\Forum\Service\ThemeCatalog::season($this->app()->registry()->get('stormForumSeason'));
                \Storm\Forum\Service\ThemeCatalog::theme($theme);
                $params = $this->filter(['surface' => 'str','path' => 'str','thread' => 'uint','forum' => 'uint','v' => 'str']);
                $params['theme'] = $theme;
                $this->app()->response()->setHeaders(['Cache-Control' => 'public, max-age=60']);
                return $this->redirect($this->buildLink('canonical:storm-theme/card', null, $params));
            }
            $ids = array_column(\Storm\Forum\Service\ThemeCatalog::load()['themes'], 'id');
            if (!in_array($theme, $ids, true)) {
                return $this->notFound();
            }
            $card['theme'] = $theme;
            $selected = \Storm\Forum\Service\ThemeCatalog::theme($theme);
            $inputs = ['/opt/storm-theme/catalog.json', '/opt/storm-theme/src/render.ts', '/opt/storm-theme/src/render-cli.ts',
                '/opt/storm-theme/assets/brand/revision.txt',
                '/opt/storm-theme/assets/' . $selected['contentLogos']['dark'],
                '/opt/storm-theme/assets/spawn.jpg'];
            $revision = '';
            foreach ($inputs as $input) {
                $revision .= RequiredFile::sha256($input);
            }
            $key = hash('sha256', json_encode($card, JSON_THROW_ON_ERROR) . $revision);
            $directory = '/var/lib/storm-forum/cards';
            if (!is_dir($directory) && !mkdir($directory, 0770, true) && !is_dir($directory)) {
                throw new \RuntimeException('Cannot create card cache');
            }
            $path = $directory . '/' . $key . '.png';
            $lock = fopen($directory . '/' . $key . '.lock', 'c');
            if (!$lock || !flock($lock, LOCK_EX)) {
                throw new \RuntimeException('Cannot lock card cache');
            }
            try {
                if (!is_file($path)) {
                    $process = proc_open(['bun', '/app/packages/storm-theme/src/render-cli.ts'], [['pipe','r'],['pipe','w'],['pipe','w']], $pipes);
                    if (!is_resource($process)) {
                        throw new \RuntimeException('Cannot start card renderer');
                    }
                    fwrite($pipes[0], json_encode($card, JSON_THROW_ON_ERROR));
                    fclose($pipes[0]);
                    $png = stream_get_contents($pipes[1]);
                    fclose($pipes[1]);
                    $error = stream_get_contents($pipes[2]);
                    fclose($pipes[2]);
                    if (proc_close($process) !== 0 || $png === false || substr($png, 0, 8) !== "\x89PNG\r\n\x1a\n") {
                        throw new \RuntimeException('Card renderer failed: ' . $error);
                    }
                    $temp = tempnam($directory, 'card-');
                    if ($temp === false || file_put_contents($temp, $png) === false || !rename($temp, $path)) {
                        throw new \RuntimeException('Cannot persist card');
                    }
                }
            } finally {
                flock($lock, LOCK_UN);
                fclose($lock);
            }
            $this->app()->response()->contentType('image/png', '');
            $this->app()->response()->setHeaders(['Cache-Control' => 'public, max-age=3600', 'X-Content-Type-Options' => 'nosniff']);
            $reply = $this->view('Storm\Forum:Image', '', ['path' => $path]);
            $reply->setResponseType('raw');
            return $reply;
        }, __FILE__, __LINE__);
    }
}
