package io.github.gwangholee507.glasspod;

import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.AccessDeniedException;
import java.nio.file.Files;
import java.nio.file.NoSuchFileException;
import java.nio.file.Path;
import java.util.regex.Pattern;

/**
 * 앱 Pod에 붙인 ServiceAccount 토큰을 파일에서 읽습니다(design.md 9장, docs/guides/T30.md 결정 6, 7).
 * kubelet이 만료 전에 파일을 갈아 끼우므로 연결할 때마다 다시 읽습니다. 토큰은 비밀이라 로그에 값을 쓰지 않습니다.
 */
final class TokenReader {
  // hello 스키마의 token 최대 길이입니다.
  static final int MAX_TOKEN_LENGTH = 4096;
  private static final Pattern TOKEN = Pattern.compile("[A-Za-z0-9._-]+");

  private final Path path;
  private final Log.Once warnings = new Log.Once(20);

  TokenReader(Path path) {
    this.path = path;
  }

  /** 읽지 못하면 이유마다 한 번 경고하고 null입니다. 서버가 token-missing으로 거절해 이유가 보입니다. */
  String read() {
    String problem;
    try {
      // FIFO나 장치 파일을 가리켜도 SDK 스레드가 멈추지 않게 보통 파일만 엽니다. projected 토큰은 링크입니다.
      if (!Files.exists(path)) {
        problem = "the file does not exist";
      } else if (!Files.isRegularFile(path)) {
        problem = "not a regular file";
      } else {
        byte[] bytes;
        try (InputStream in = Files.newInputStream(path)) {
          // 뒤에 줄바꿈 하나가 붙어도 읽을 수 있게 한 글자 더, 넘는지 보려고 한 글자 더 읽습니다.
          bytes = in.readNBytes(MAX_TOKEN_LENGTH + 2);
        }
        String text = new String(bytes, StandardCharsets.UTF_8).strip();
        if (bytes.length == MAX_TOKEN_LENGTH + 2 || text.length() > MAX_TOKEN_LENGTH) {
          problem = "the file is longer than " + MAX_TOKEN_LENGTH + " characters";
        } else if (text.isEmpty()) {
          problem = "the file is empty";
        } else if (!TOKEN.matcher(text).matches()) {
          problem = "the file does not look like a token";
        } else {
          Log.debug(() -> "token read (" + text.length() + " characters)");
          return text;
        }
      }
    } catch (AccessDeniedException denied) {
      problem = "permission denied";
    } catch (NoSuchFileException gone) {
      problem = "the file does not exist";
    } catch (IOException | SecurityException error) {
      problem = error.getClass().getSimpleName();
    }
    warnings.warn(
        "token:" + problem,
        "cannot read GLASSPOD_TOKEN_FILE (" + problem + "); connecting without a token");
    return null;
  }
}
