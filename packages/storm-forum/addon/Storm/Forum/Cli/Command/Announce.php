<?php

declare(strict_types=1);

namespace Storm\Forum\Cli\Command;

use Storm\Forum\Service\HistoryRecords;
use Symfony\Component\Console\Input\InputInterface;
use Symfony\Component\Console\Input\InputOption;
use Symfony\Component\Console\Input\StreamableInputInterface;
use Symfony\Component\Console\Output\OutputInterface;

/**
 * Keyed editorial publication, separate from retired generated seed threads.
 *
 * Reads one announcement object from stdin:
 * {"key": "...", "authorId": 1, "node": "news", "title": "...", "message": "..."}.
 * The registry receipt stormForumAnnouncements[key] makes publication idempotent.
 */
final class Announce extends \XF\Cli\Command\AbstractCommand
{
    private const LOCK = 'storm-forum-announcement';
    private const SLUG = '/^[a-z0-9-]{1,64}$/D';

    protected function configure(): void
    {
        $this->setName('storm:announce')
            ->setDescription('Preview a keyed announcement read as JSON from stdin; --publish posts it once.')
            ->addOption('publish', null, InputOption::VALUE_NONE, 'Publish the announcement through the native thread service.')
            ->addOption('json', null, InputOption::VALUE_NONE, 'Print one JSON result line instead of operator text.');
    }

    protected function execute(InputInterface $input, OutputInterface $output): int
    {
        try {
            return $this->publish($input, $output);
        } catch (InvalidAnnouncement $error) {
            // Native validation can include private content. Automation receives only a stable code.
            $output->writeln($input->getOption('json') ? 'Invalid forum announcement.' : $error->getMessage());
            return 65;
        }
    }

    private function publish(InputInterface $input, OutputInterface $output): int
    {
        $announcement = $this->readAnnouncement($input);
        $app = \XF::app();
        $author = $app->em()->find('XF:User', $announcement['authorId']);
        $map = $app->registry()->get('stormForumMap');
        $forum = $app->em()->find('XF:Forum', HistoryRecords::id($map['node:' . $announcement['node']] ?? null) ?? 0);
        if (!$author || !$author->is_admin || $author->user_state !== 'valid' || !$forum) {
            throw new InvalidAnnouncement('The editorial author must be a valid administrator and the node a managed forum.');
        }
        $json = (bool) $input->getOption('json');
        $report = static function (string $status, ?\XF\Entity\Thread $thread, string $text) use ($app, $output, $json): int {
            $url = $thread ? $app->router('public')->buildLink('canonical:threads', $thread) : null;
            $output->writeln($json
                ? json_encode(['status' => $status, 'threadId' => $thread?->thread_id, 'url' => $url], JSON_THROW_ON_ERROR | JSON_UNESCAPED_SLASHES)
                : ($url === null ? $text : $text . ' ' . $url));
            return 0;
        };
        return \XF::asVisitor($author, function () use ($app, $forum, $announcement, $input, $output, $json, $report): int {
            if (!$forum->canView() || !$forum->canCreateThread()) {
                throw new InvalidAnnouncement('The editorial author cannot publish in the target forum.');
            }
            $db = $app->db();
            // One lock for every key: the receipt registry is a single read-modify-write value.
            if (!$db->fetchOne('SELECT GET_LOCK(?, 10)', [self::LOCK])) {
                throw new \RuntimeException('Another announcement publication owns the lock.');
            }
            try {
                $published = $app->registry()->get('stormForumAnnouncements') ?: [];
                $id = $published[$announcement['key']] ?? null;
                if ($id !== null) {
                    $thread = $app->em()->find('XF:Thread', HistoryRecords::id($id) ?? 0);
                    if (!$thread || $thread->node_id !== $forum->node_id || $thread->user_id !== $announcement['authorId']) {
                        throw new InvalidAnnouncement('The published announcement differs from its recorded target.');
                    }
                    return $report('existing', $thread, 'Already published:');
                }
                $creator = $app->service('XF:Thread\Creator', $forum);
                $creator->setContent($announcement['title'], $announcement['message']);
                if (!$creator->validate($errors)) {
                    throw new InvalidAnnouncement('Native announcement validation failed.');
                }
                if (!$input->getOption('publish')) {
                    if (!$json) {
                        $output->writeln($announcement['title'] . "\n\n" . $announcement['message']);
                    }
                    return $report('preview', null, 'Preview only. Use --publish to post it once.');
                }
                $db->beginTransaction();
                try {
                    $thread = $creator->save();
                    $published[$announcement['key']] = $thread->thread_id;
                    $app->registry()->set('stormForumAnnouncements', $published);
                    $db->commit();
                } catch (\Throwable $error) {
                    $db->rollback();
                    throw $error;
                }
                return $report('created', $thread, 'Published:');
            } finally {
                $db->fetchOne('SELECT RELEASE_LOCK(?)', [self::LOCK]);
            }
        });
    }

    /** @return array{authorId:int,key:string,message:string,node:string,title:string} */
    private function readAnnouncement(InputInterface $input): array
    {
        $stream = ($input instanceof StreamableInputInterface ? $input->getStream() : null) ?? STDIN;
        if (stream_isatty($stream)) {
            throw new InvalidAnnouncement('Pipe the announcement JSON on stdin, for example < /opt/storm-forum/config/welcome-announcement.json.');
        }
        $body = stream_get_contents($stream);
        try {
            // An unreadable stream is rejected like an empty one.
            $announcement = json_decode($body === false ? '' : $body, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException $error) {
            throw new InvalidAnnouncement('The announcement must be valid JSON.', 0, $error);
        }
        $keys = is_array($announcement) ? array_keys($announcement) : [];
        sort($keys);
        if ($keys !== ['authorId', 'key', 'message', 'node', 'title']
            || !is_int($announcement['authorId']) || $announcement['authorId'] < 1
            || !is_string($announcement['key']) || !preg_match(self::SLUG, $announcement['key'])
            || !is_string($announcement['node']) || !preg_match(self::SLUG, $announcement['node'])
            || !is_string($announcement['title']) || trim($announcement['title']) === ''
            || !is_string($announcement['message']) || trim($announcement['message']) === '') {
            throw new InvalidAnnouncement('The announcement must have exactly a positive authorId, slug key and node, and non-empty title and message.');
        }
        return $announcement;
    }
}
