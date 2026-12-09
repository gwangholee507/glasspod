package io.github.gwangholee507.glasspod.demo;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.concurrent.CompletableFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import org.junit.jupiter.api.Test;

class FakeDbTest {
  @Test
  void hangHoldsQueriesUntilReleased() throws Exception {
    FakeDb db = new FakeDb();
    db.hang();
    CompletableFuture<Void> query = CompletableFuture.runAsync(db::query);
    // 시간 제한(1000ms)보다 오래 기다려도 끝나지 않습니다.
    assertThatThrownBy(() -> query.get(1500, TimeUnit.MILLISECONDS))
        .isInstanceOf(TimeoutException.class);
    db.release();
    query.get(2, TimeUnit.SECONDS);
    assertThat(query).isCompleted();
  }

  @Test
  void slowBeyondTheTimeoutThrows() {
    FakeDb db = new FakeDb();
    db.slow(1500);
    assertThatThrownBy(db::query)
        .isInstanceOf(FakeDb.DbTimeoutException.class)
        .hasMessage("DB timeout after 1000ms");
  }
}
