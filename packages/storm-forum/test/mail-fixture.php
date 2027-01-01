<?php

declare(strict_types=1);

// A disposable mail server that offers STARTTLS, like the real one, and keeps what
// it is given in /tmp/storm-forum/mail.txt. Runs as root in the test forum.
$host = 'mail.mail.svc.cluster.local';
$authority = '/etc/storm-forum/smtp-ca/ca.crt';
$key = openssl_pkey_new(['private_key_type' => OPENSSL_KEYTYPE_EC, 'curve_name' => 'prime256v1']);
$settings = '/tmp/storm-forum-mail.pem';
file_put_contents($settings, "[req]\ndistinguished_name=name\n[name]\n[v3]\nsubjectAltName=DNS:{$host}\nbasicConstraints=CA:TRUE\n");
$options = ['config' => $settings, 'digest_alg' => 'sha256', 'x509_extensions' => 'v3'];
$request = $key === false ? false : openssl_csr_new(['commonName' => $host], $key, $options);
if ($key === false || !$request instanceof OpenSSLCertificateSigningRequest) {
    throw new RuntimeException('Could not make a mail certificate');
}
$certificate = openssl_csr_sign($request, null, $key, 1, $options);
if ($certificate === false) {
    throw new RuntimeException('Could not sign the mail certificate');
}
openssl_x509_export($certificate, $public);
openssl_pkey_export($key, $private);
if (!is_string($public) || !is_string($private)) {
    throw new RuntimeException('Could not export the mail certificate');
}
if (!is_dir(dirname($authority))) {
    mkdir(dirname($authority), 0o755, true);
}
file_put_contents($authority, $public);
file_put_contents($settings, $public . $private);
file_put_contents('/etc/hosts', "127.0.0.1 {$host}\n", FILE_APPEND);

$context = stream_context_create(['ssl' => ['local_cert' => $settings]]);
$server = stream_socket_server('tcp://127.0.0.1:25', $code, $problem, context: $context);
if ($server === false) {
    throw new RuntimeException("Could not listen: {$problem}");
}
for (;;) {
    $client = stream_socket_accept($server, -1);
    if ($client === false) {
        continue;
    }
    fwrite($client, "220 disposable mail fixture\r\n");
    while (($line = fgets($client)) !== false) {
        $command = strtoupper(substr($line, 0, 4));
        if ($command === 'DATA') {
            fwrite($client, "354 go on\r\n");
            $mail = '';
            while (($line = fgets($client)) !== false && rtrim($line) !== '.') {
                $mail .= $line;
            }
            file_put_contents('/tmp/storm-forum/mail.txt', quoted_printable_decode($mail) . "\n=== end ===\n", FILE_APPEND);
        }
        fwrite($client, match ($command) {
            'EHLO' => "250-fixture\r\n250-STARTTLS\r\n250 AUTH PLAIN\r\n",
            'STAR' => "220 go on\r\n",
            'AUTH' => "235 accepted\r\n",
            'QUIT' => "221 bye\r\n",
            default => "250 accepted\r\n",
        });
        if ($command === 'STAR' && stream_socket_enable_crypto($client, true, STREAM_CRYPTO_METHOD_TLS_SERVER) !== true) {
            break;
        }
        if ($command === 'QUIT') {
            break;
        }
    }
    fclose($client);
}
