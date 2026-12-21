#ifndef VOLTA_AGENT_CLIENT_CONNECT_REACTOR_H_
#define VOLTA_AGENT_CLIENT_CONNECT_REACTOR_H_

#include <condition_variable>
#include <mutex>
#include <queue>
#include <stop_token>

#include "iwriter.h"
#include "logger/logger.h"
#include "volta.grpc.pb.h"

namespace volta {
namespace agent {
namespace client {

class IMessageHandler;

class ConnectReactor final
    : public grpc::ClientBidiReactor<::volta::ControlMessage,
                                     ::volta::ControlMessage>,
      public IWriter<::volta::ControlMessage> {
 public:
  explicit ConnectReactor(IMessageHandler* handler, const std::string& id,
                          const std::string& hostname, const std::string& alias,
                          ::volta::VoltaCollector::Stub* stub,
                          std::unique_ptr<logging::Logger> logger);
  ~ConnectReactor() override;

  void Start();

  // ClientBidiReactor
  void OnWriteDone(bool ok) override;
  void OnReadDone(bool ok) override;
  void OnDone(const grpc::Status& status) override;

  // IWriter
  void EnqueueWrite(::volta::ControlMessage msg) override;

  ::volta::ControlMessage CreateMessage(::volta::MessageType type,
                                        const std::string& payload = "");
  static ::volta::ControlMessage CreateHelloMessage(const std::string& hostname,
                                                    const std::string& alias);
  void Cancel();
  grpc::Status Await(std::stop_token stop_token = {});

 private:
  void Write() override;  // IWriter

  IMessageHandler* handler_;
  ::volta::VoltaCollector::Stub* stub_;
  std::unique_ptr<logging::Logger> logger_;
  std::string id_;
  std::string hostname_;
  std::string alias_;
  grpc::ClientContext context_;

  ::volta::ControlMessage res_;

  std::mutex mu_;
  grpc::Status status_;
  std::condition_variable cv_;
  bool started_ = false;
  bool done_ = false;
  bool cancelled_ = false;
  bool write_failed_ = false;
};

}  // namespace client
}  // namespace agent
}  // namespace volta

#endif  // VOLTA_AGENT_CLIENT_CONNECT_REACTOR_H_