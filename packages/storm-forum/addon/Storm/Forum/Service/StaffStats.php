<?php

declare(strict_types=1);

namespace Storm\Forum\Service;

/** Fixed upstream and fixed routes: never forward cookies, headers, or URLs from the browser. */
final class StaffStats
{
    private const BASE = 'http://storm-stats-admin.storm-stats.svc.cluster.local:7421';
    private const OWNER_BASE = 'http://storm-stats-owner.storm-stats.svc.cluster.local:7423';

    public static function ownerPath(string $resource, string $linkedUuid): ?string
    {
        if (!in_array($resource, ['social', 'connection'], true)
            || preg_match('/\A[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}\z/D', $linkedUuid) !== 1) {
            return null;
        }
        return '/api/owner/' . $resource . '/' . strtolower($linkedUuid);
    }

    /** @return array{status: 200, data: array<array-key, mixed>}|array{status: 404|503} */
    public static function fetchOwner(string $resource, string $linkedUuid): array
    {
        $path = self::ownerPath($resource, $linkedUuid);
        if ($path === null) {
            throw new \InvalidArgumentException('Invalid owner stats request');
        }
        return self::getJson(self::OWNER_BASE . $path);
    }

    public static function playerPath(string $player): ?string
    {
        if (!preg_match('/\A(?:[A-Za-z0-9_]{1,16}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})\z/D', $player)) {
            return null;
        }
        return '/api/staff/players/' . rawurlencode($player) . '/moderation';
    }

    public static function evidencePath(string $event, string $chunk): ?string
    {
        if (!preg_match('/\A[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\z/D', $event)
            || !preg_match('/\A(?:0|[1-9][0-9]{0,15})\z/D', $chunk)
            || (strlen($chunk) === 16 && strcmp($chunk, '9007199254740991') > 0)) {
            return null;
        }
        return '/api/staff/evidence/' . $event . '/chunks/' . $chunk;
    }

    public static function fetch(string $path): array
    {
        $evidence = [];
        $isEvidence = preg_match('#\A/api/staff/evidence/([0-9a-fA-F-]{36})/chunks/([0-9]+)\z#D', $path, $evidence)
            && self::evidencePath($evidence[1], $evidence[2]) === $path;
        if ($path !== '/api/staff/moderation'
            && !preg_match('#\A/api/staff/players/(?:[A-Za-z0-9_]{1,16}|[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})/moderation\z#D', $path)
            && !$isEvidence) {
            throw new \InvalidArgumentException('Unsupported staff stats route');
        }
        return self::getJson(self::BASE . $path);
    }

    /** @return array{status: 200, data: array<array-key, mixed>}|array{status: 404|503} */
    private static function getJson(string $url): array
    {
        $context = stream_context_create(['http' => [
            'method' => 'GET', 'timeout' => 5, 'follow_location' => 0,
            'ignore_errors' => true, 'header' => "Accept: application/json\r\n",
        ]]);
        $body = @file_get_contents($url, false, $context, 0, 2097153);
        $status = $http_response_header[0] ?? '';
        if (preg_match('#\AHTTP/\S+ 404(?: |$)#', $status)) {
            return ['status' => 404];
        }
        if (!preg_match('#\AHTTP/\S+ 200(?: |$)#', $status) || $body === false || strlen($body) > 2097152) {
            return ['status' => 503];
        }
        try {
            $data = json_decode($body, true, 512, JSON_THROW_ON_ERROR);
        } catch (\JsonException $e) {
            return ['status' => 503];
        }
        return is_array($data) ? ['status' => 200, 'data' => $data] : ['status' => 503];
    }
}
