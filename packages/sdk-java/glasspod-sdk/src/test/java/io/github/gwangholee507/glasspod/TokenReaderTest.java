package io.github.gwangholee507.glasspod;

import static org.assertj.core.api.Assertions.assertThat;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class TokenReaderTest {
  @TempDir Path folder;

  @Test
  void readsTheFileEveryTime() throws IOException {
    Path file = Files.writeString(folder.resolve("token"), "aaa.bbb.ccc\n");
    // projected 볼륨의 토큰은 링크입니다.
    Path link = Files.createSymbolicLink(folder.resolve("link"), file);
    TokenReader reader = new TokenReader(link);

    assertThat(reader.read()).isEqualTo("aaa.bbb.ccc");
    Files.writeString(file, "ddd");
    assertThat(reader.read()).isEqualTo("ddd");
  }

  @Test
  void sendsNothingWhenTheFileIsNotAToken() throws IOException {
    assertThat(new TokenReader(folder.resolve("none")).read()).isNull();
    assertThat(new TokenReader(folder).read()).isNull();
    Path file = folder.resolve("token");
    for (String content : new String[] {"", "  \n", "two words", "x".repeat(4097)}) {
      Files.writeString(file, content);
      assertThat(new TokenReader(file).read()).isNull();
    }
    Files.writeString(file, "x".repeat(4096) + "\n");
    assertThat(new TokenReader(file).read()).hasSize(4096);
  }
}
